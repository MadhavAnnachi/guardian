#include "guardian_ipc.h"
#include "guardian_msg.h"
#include "guardian_time.h"
#include "guardian_udp.h"

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*
 * guardian_rt — periodic controller.
 *
 * Usage:
 *   guardian_rt [--chid N] [--hz 250] [--demo wall|dropout|death] [--seconds N]
 *   guardian_rt --lab IP[:PORT] [--hz 250] [--seconds N]
 *
 * --demo   local wall stub, auto re-arm at neutral (default, 8 s).
 * --lab    laptop spring-damper simulator over UDP (default port 47470).
 *          Contact force comes from the lab; information age is measured
 *          from the echoed stamp. Re-arm and disarm only happen when the
 *          operator asks from the dashboard (token change). Runs until
 *          killed unless --seconds is given.
 */

typedef struct {
  double wall_pos;
  double k;
  double b;
  double prev_x;
  int has_prev;
} wall_model_t;

static float wall_force(wall_model_t *m, double x, double dt) {
  double v = 0.0;
  if (m->has_prev && dt > 0.0) v = (x - m->prev_x) / dt;
  m->prev_x = x;
  m->has_prev = 1;
  const double pen = x - m->wall_pos;
  if (pen <= 0.0) return 0.0f;
  const double f = -(m->k * pen + m->b * v);
  return f < 0.0 ? (float)f : 0.0f;
}

static float duty_from_force(float force) {
  float requested = force / 8.0f;
  if (requested > 1.0f) requested = 1.0f;
  if (requested < -1.0f) requested = -1.0f;
  return requested;
}

static int send_rearm(
    guardian_connection_t *conn,
    uint32_t session,
    uint32_t seq,
    int64_t now,
    int64_t echo_ns,
    float requested,
    int has_fresh,
    int64_t timeout_ns) {
  guardian_command_msg_t arm;
  memset(&arm, 0, sizeof(arm));
  arm.hdr.version = GUARDIAN_PROTOCOL_VERSION;
  arm.hdr.type = GUARDIAN_MSG_REARM;
  arm.hdr.session_id = session;
  arm.hdr.sequence = seq;
  arm.generated_at_ns = now;
  arm.echo_generated_at_ns = echo_ns;
  arm.requested_duty = requested;
  arm.has_fresh_packet = (uint8_t)has_fresh;
  arm.controller_alive = 1;
  guardian_status_msg_t st;
  size_t n = 0;
  if (guardian_send(conn, &arm, sizeof(arm), &st, sizeof(st), &n, timeout_ns) !=
      0) {
    return 0;
  }
  fprintf(stderr, "[rt] rearm => arm=%u fault=%u\n", st.arm_state, st.fault);
  return st.arm_state == GUARDIAN_ARMED;
}

static void send_disarm(
    guardian_connection_t *conn,
    uint32_t session,
    uint32_t seq,
    int64_t timeout_ns) {
  guardian_header_t hdr;
  memset(&hdr, 0, sizeof(hdr));
  hdr.version = GUARDIAN_PROTOCOL_VERSION;
  hdr.type = GUARDIAN_MSG_DISARM;
  hdr.session_id = session;
  hdr.sequence = seq;
  guardian_status_msg_t st;
  size_t n = 0;
  if (guardian_send(conn, &hdr, sizeof(hdr), &st, sizeof(st), &n, timeout_ns) ==
      0) {
    fprintf(stderr, "[rt] disarm => arm=%u fault=%u\n", st.arm_state, st.fault);
  }
}

int main(int argc, char **argv) {
  int chid = 1;
  int hz = 250;
  int seconds = -1;
  const char *demo = "wall";
  const char *lab = NULL;

  for (int i = 1; i < argc; ++i) {
    if (strcmp(argv[i], "--chid") == 0 && i + 1 < argc) {
      chid = atoi(argv[++i]);
    } else if (strcmp(argv[i], "--hz") == 0 && i + 1 < argc) {
      hz = atoi(argv[++i]);
    } else if (strcmp(argv[i], "--demo") == 0 && i + 1 < argc) {
      demo = argv[++i];
    } else if (strcmp(argv[i], "--lab") == 0 && i + 1 < argc) {
      lab = argv[++i];
    } else if (strcmp(argv[i], "--seconds") == 0 && i + 1 < argc) {
      seconds = atoi(argv[++i]);
    }
  }
  if (hz < 50) hz = 50;
  if (hz > 1000) hz = 1000;
  if (seconds < 0) seconds = lab ? 0 : 8;
  const int64_t period_ns = 1000000000LL / hz;

  guardian_udp_t udp = {.fd = -1};
  if (lab && guardian_udp_open(&udp, lab) != 0) {
    perror("guardian_udp_open");
    fprintf(stderr, "[rt] --lab expects IP[:PORT], e.g. 192.168.1.25:%d\n",
            GUARDIAN_UDP_PORT);
    return 1;
  }

  guardian_connection_t *conn = NULL;
  if (guardian_connect(chid, &conn) != 0) {
    perror("guardian_connect");
    fprintf(stderr, "[rt] is guardian_supervisor running?\n");
    return 1;
  }

  wall_model_t wall = {
      .wall_pos = 0.35, .k = 18.0, .b = 0.35, .prev_x = 0.0, .has_prev = 0};

  /* A restarted controller gets a new session, so the supervisor rejects
   * it until the operator re-arms. The local demo keeps session 1. */
  uint32_t session = 1;
  if (lab) session = (uint32_t)((guardian_now_ns() / 1000000LL) & 0x7fffffffLL) | 1u;
  uint32_t seq = 0;
  int controller_alive = 1;
  int drop_packets = 0;
  int armed = 0;

  guardian_udp_response_t latest;
  memset(&latest, 0, sizeof(latest));
  int have_response = 0;
  uint32_t rearm_token = 0;
  uint32_t disarm_token = 0;
  uint32_t responses = 0;
  uint32_t send_failures = 0;
  guardian_status_msg_t last_status;
  memset(&last_status, 0, sizeof(last_status));
  last_status.arm_state = GUARDIAN_DISARMED;

  fprintf(stderr,
          "[rt] connected chid=%d hz=%d %s%s session=%u seconds=%d\n",
          chid,
          hz,
          lab ? "lab=" : "demo=",
          lab ? lab : demo,
          session,
          seconds);

  /* Phase 0 (demo only): re-arm at neutral before any wall contact. */
  if (!lab) {
    const int64_t now = guardian_now_ns();
    armed = send_rearm(conn, session, seq, now, now, 0.0f, 1, period_ns);
  }

  int64_t deadline = guardian_now_ns() + period_ns;
  const int64_t start = guardian_now_ns();
  const long total_ticks = seconds > 0 ? (long)hz * seconds : -1;

  for (long tick = 0; total_ticks < 0 || tick < total_ticks; ++tick) {
    const int64_t now = guardian_now_ns();
    const double t = (double)(now - start) / 1e9;
    const double dt = 1.0 / (double)hz;

    double angle = 0.05;
    float force = 0.0f;
    int64_t echo_ns = now;
    int has_fresh = 0;

    if (lab) {
      guardian_udp_response_t r;
      const int got = guardian_udp_poll_response(&udp, session, &r);
      if (got > 0) {
        if (!have_response) {
          /* Adopt the lab's current tokens: connecting is not a re-arm. */
          rearm_token = r.rearm_token;
          disarm_token = r.disarm_token;
          fprintf(stderr, "[rt] lab responding (rearm_token=%u)\n", rearm_token);
        }
        if (!have_response || r.echo_generated_at_ns >= latest.echo_generated_at_ns) {
          latest = r;
        }
        have_response = 1;
        responses += (uint32_t)got;
      }
      if (have_response) {
        /* Always pass the newest echo: when responses stop, info age keeps
         * growing and the supervisor fades on real staleness. */
        force = latest.contact_force;
        echo_ns = latest.echo_generated_at_ns;
        angle = latest.paddle_angle;
        has_fresh = 1;
      }
    } else {
      /* Hold neutral 0.4s, sweep into wall, retreat after 4s. */
      if (t > 0.4 && t <= 4.0) {
        angle = 0.10 + 0.55 * (0.5 + 0.5 * sin(2.0 * 3.1415926535 * 0.35 * (t - 0.4)));
      }
      if (strcmp(demo, "dropout") == 0 && t > 2.0) drop_packets = 1;
      if (strcmp(demo, "death") == 0 && t > 2.0) controller_alive = 0;
      if (!drop_packets && controller_alive) {
        force = wall_force(&wall, angle, dt);
        has_fresh = 1;
      }
    }

    const float requested = has_fresh ? duty_from_force(force) : 0.0f;

    if (lab && have_response) {
      if (latest.disarm_token != disarm_token) {
        disarm_token = latest.disarm_token;
        send_disarm(conn, session, seq, period_ns);
      }
      if (latest.rearm_token != rearm_token) {
        rearm_token = latest.rearm_token;
        armed = send_rearm(
            conn, session, seq, now, echo_ns, requested, has_fresh, period_ns);
      }
    } else if (!lab && !armed && has_fresh && fabs(requested) < 0.05) {
      armed = send_rearm(conn, session, seq, now, now, 0.0f, 1, period_ns);
    }

    if (controller_alive) {
      seq += 1;
      guardian_command_msg_t cmd;
      memset(&cmd, 0, sizeof(cmd));
      cmd.hdr.version = GUARDIAN_PROTOCOL_VERSION;
      cmd.hdr.type = GUARDIAN_MSG_COMMAND;
      cmd.hdr.session_id = session;
      cmd.hdr.sequence = seq;
      cmd.generated_at_ns = now;
      cmd.echo_generated_at_ns = echo_ns;
      cmd.requested_duty = requested;
      cmd.has_fresh_packet = (uint8_t)has_fresh;
      cmd.controller_alive = 1;

      guardian_status_msg_t status;
      size_t n = 0;
      const int rc = guardian_send(
          conn, &cmd, sizeof(cmd), &status, sizeof(status), &n, period_ns);
      uint32_t flags = 0;
      if (rc != 0) {
        send_failures += 1;
        flags |= GUARDIAN_UDP_FLAG_SUPERVISOR_DOWN;
        memset(&last_status, 0, sizeof(last_status));
        last_status.arm_state = GUARDIAN_DISARMED;
        if (!lab || send_failures % (uint32_t)hz == 1) {
          fprintf(stderr, "[rt] MsgSend timeout/fail at seq=%u\n", seq);
        }
      } else {
        last_status = status;
      }

      if (lab) {
        guardian_udp_request_t req;
        memset(&req, 0, sizeof(req));
        req.magic = GUARDIAN_UDP_REQUEST_MAGIC;
        req.session_id = session;
        req.sequence = seq;
        req.flags = flags | GUARDIAN_UDP_FLAG_ANGLE_FROM_LAB;
        req.generated_at_ns = now;
        req.requested_duty = requested;
        req.applied_duty = last_status.applied_duty;
        req.authority = last_status.authority;
        req.arm_state = last_status.arm_state;
        req.fault = last_status.fault;
        req.info_age_ms = has_fresh ? (float)((double)(now - echo_ns) / 1e6) : -1.0f;
        req.paddle_angle = (float)angle;
        guardian_udp_send_request(&udp, &req);
        if (tick % hz == 0) {
          printf(
              "t=%.1f seq=%u responses=%u age=%.1fms force=%.2f req=%.3f "
              "applied=%.3f auth=%.2f arm=%u fault=%u\n",
              t,
              seq,
              responses,
              req.info_age_ms,
              force,
              requested,
              last_status.applied_duty,
              last_status.authority,
              last_status.arm_state,
              last_status.fault);
          fflush(stdout);
        }
      } else if (rc == 0 && tick % (hz / 5) == 0) {
        printf(
            "t=%.2f seq=%u angle=%.3f force=%.2f req=%.3f applied=%.3f auth=%.2f "
            "arm=%u fault=%u\n",
            t,
            seq,
            angle,
            force,
            requested,
            status.applied_duty,
            status.authority,
            status.arm_state,
            status.fault);
        fflush(stdout);
      }
    } else if (tick % hz == 0) {
      fprintf(stderr, "[rt] controller dead — no new commands\n");
    }

    const int64_t late = guardian_sleep_until_ns(deadline);
    deadline += period_ns;
    if (late > period_ns && tick % hz == 0) {
      fprintf(stderr, "[rt] deadline miss lateness_ns=%lld\n", (long long)late);
    }
  }

  guardian_udp_close(&udp);
  guardian_disconnect(conn);
  return 0;
}
