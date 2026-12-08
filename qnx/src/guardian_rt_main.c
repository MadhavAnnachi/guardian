#include "guardian_ipc.h"
#include "guardian_msg.h"
#include "guardian_time.h"

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*
 * guardian_rt — periodic controller.
 *
 * Usage:
 *   guardian_rt [--chid N] [--hz 250] [--demo wall|dropout|death]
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

static int send_rearm(
    guardian_connection_t *conn,
    uint32_t session,
    uint32_t seq,
    int64_t now,
    int64_t timeout_ns) {
  guardian_command_msg_t arm;
  memset(&arm, 0, sizeof(arm));
  arm.hdr.version = GUARDIAN_PROTOCOL_VERSION;
  arm.hdr.type = GUARDIAN_MSG_REARM;
  arm.hdr.session_id = session;
  arm.hdr.sequence = seq;
  arm.generated_at_ns = now;
  arm.echo_generated_at_ns = now;
  arm.requested_duty = 0.0f;
  arm.has_fresh_packet = 1;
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

int main(int argc, char **argv) {
  int chid = 1;
  int hz = 250;
  const char *demo = "wall";

  for (int i = 1; i < argc; ++i) {
    if (strcmp(argv[i], "--chid") == 0 && i + 1 < argc) {
      chid = atoi(argv[++i]);
    } else if (strcmp(argv[i], "--hz") == 0 && i + 1 < argc) {
      hz = atoi(argv[++i]);
    } else if (strcmp(argv[i], "--demo") == 0 && i + 1 < argc) {
      demo = argv[++i];
    }
  }
  if (hz < 50) hz = 50;
  if (hz > 1000) hz = 1000;
  const int64_t period_ns = 1000000000LL / hz;

  guardian_connection_t *conn = NULL;
  if (guardian_connect(chid, &conn) != 0) {
    perror("guardian_connect");
    fprintf(stderr, "[rt] is guardian_supervisor running?\n");
    return 1;
  }

  wall_model_t wall = {
      .wall_pos = 0.35, .k = 18.0, .b = 0.35, .prev_x = 0.0, .has_prev = 0};

  uint32_t session = 1;
  uint32_t seq = 0;
  int controller_alive = 1;
  int drop_packets = 0;
  int armed = 0;

  fprintf(stderr,
          "[rt] connected chid=%d hz=%d demo=%s\n",
          chid,
          hz,
          demo);

  /* Phase 0: re-arm at neutral before any wall contact. */
  {
    const int64_t now = guardian_now_ns();
    armed = send_rearm(conn, session, seq, now, period_ns);
  }

  int64_t deadline = guardian_now_ns() + period_ns;
  const int64_t start = guardian_now_ns();
  const int total_ticks = hz * 8;

  for (int tick = 0; tick < total_ticks; ++tick) {
    const int64_t now = guardian_now_ns();
    const double t = (double)(now - start) / 1e9;
    const double dt = 1.0 / (double)hz;

    /* Hold neutral 0.4s, sweep into wall, retreat after 4s. */
    double angle = 0.05;
    if (t > 0.4 && t <= 4.0) {
      angle = 0.10 + 0.55 * (0.5 + 0.5 * sin(2.0 * 3.1415926535 * 0.35 * (t - 0.4)));
    } else if (t > 4.0) {
      angle = 0.05;
    }

    if (strcmp(demo, "dropout") == 0 && t > 2.0) drop_packets = 1;
    if (strcmp(demo, "death") == 0 && t > 2.0) controller_alive = 0;

    float force = 0.0f;
    int64_t echo_ns = now;
    int has_fresh = 0;
    if (!drop_packets && controller_alive) {
      force = wall_force(&wall, angle, dt);
      echo_ns = now;
      has_fresh = 1;
    }

    float requested = 0.0f;
    if (has_fresh) {
      requested = force / 8.0f;
      if (requested > 1.0f) requested = 1.0f;
      if (requested < -1.0f) requested = -1.0f;
    }

    if (!armed && has_fresh && fabs(requested) < 0.05) {
      armed = send_rearm(conn, session, seq, now, period_ns);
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
      if (rc != 0) {
        fprintf(stderr, "[rt] MsgSend timeout/fail at seq=%u\n", seq);
      } else if (tick % (hz / 5) == 0) {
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

  guardian_disconnect(conn);
  return 0;
}
