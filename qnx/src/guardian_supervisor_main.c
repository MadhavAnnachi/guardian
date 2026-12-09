#include "guardian_ipc.h"
#include "guardian_msg.h"
#include "guardian_policy.h"
#include "guardian_time.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*
 * guardian_supervisor — sole authorized actuator path.
 *
 * Idle timer: if the controller stops sending, authority still ages out.
 *
 * Logging stays off the hot path: one line per arm/fault change plus an
 * optional low-rate summary. Per-command lines (--verbose) cost a write()
 * every tick and showed up as ~200 ms stalls at 250 Hz on the Pi.
 *
 * Usage:
 *   guardian_supervisor [--verbose] [--summary-hz N] [--print-chid]
 */

typedef struct {
  int verbose;
  double summary_hz; /* 0 disables the periodic summary */
  int have_state;
  uint32_t arm_state;
  uint32_t fault;
  int64_t start_ns;
  int64_t last_summary_ns;
  uint32_t commands; /* since last summary */
  uint32_t commands_total;
  uint32_t fades;   /* entries into FADING */
  uint32_t disarms; /* entries into DISARMED */
  float applied_duty;
  float authority;
} supervisor_log_t;

static const char *arm_name(uint32_t s) {
  switch (s) {
    case GUARDIAN_ARMED:
      return "ARMED";
    case GUARDIAN_FADING:
      return "FADING";
    default:
      return "DISARMED";
  }
}

static const char *fault_name(uint32_t f) {
  switch (f) {
    case GUARDIAN_FAULT_NONE:
      return "NONE";
    case GUARDIAN_FAULT_STALE_INFO:
      return "STALE_INFO";
    case GUARDIAN_FAULT_DROPOUT:
      return "DROPOUT";
    case GUARDIAN_FAULT_BAD_SEQUENCE:
      return "BAD_SEQUENCE";
    case GUARDIAN_FAULT_BAD_SESSION:
      return "BAD_SESSION";
    case GUARDIAN_FAULT_OUT_OF_RANGE:
      return "OUT_OF_RANGE";
    case GUARDIAN_FAULT_CONTROLLER_DEAD:
      return "CONTROLLER_DEAD";
    case GUARDIAN_FAULT_SUPERVISOR_HOLD:
      return "SUPERVISOR_HOLD";
    case GUARDIAN_FAULT_MANUAL_DISARM:
      return "MANUAL_DISARM";
    default:
      return "UNKNOWN";
  }
}

/* One line per arm/fault change. */
static void note_status(
    supervisor_log_t *lg,
    const guardian_status_msg_t *status,
    const char *source,
    int64_t now) {
  lg->applied_duty = status->applied_duty;
  lg->authority = status->authority;
  if (lg->have_state && status->arm_state == lg->arm_state &&
      status->fault == lg->fault) {
    return;
  }
  if (lg->have_state && status->arm_state != lg->arm_state) {
    if (status->arm_state == GUARDIAN_FADING) lg->fades += 1;
    if (status->arm_state == GUARDIAN_DISARMED) lg->disarms += 1;
  }
  fprintf(stderr,
          "[supervisor] t=%.3f %s -> %s fault=%s duty=%.3f auth=%.2f "
          "(%s session=%u seq=%u)\n",
          (double)(now - lg->start_ns) / 1e9,
          lg->have_state ? arm_name(lg->arm_state) : "START",
          arm_name(status->arm_state),
          fault_name(status->fault),
          status->applied_duty,
          status->authority,
          source,
          status->hdr.session_id,
          status->hdr.sequence);
  lg->have_state = 1;
  lg->arm_state = status->arm_state;
  lg->fault = status->fault;
}

static void maybe_summary(supervisor_log_t *lg, int64_t now) {
  if (lg->summary_hz <= 0.0) return;
  const int64_t every_ns = (int64_t)(1e9 / lg->summary_hz);
  if (now - lg->last_summary_ns < every_ns) return;
  const double span_s = (double)(now - lg->last_summary_ns) / 1e9;
  fprintf(stderr,
          "[supervisor] summary t=%.1f cmds=%u (%.0f/s) %s %s duty=%.3f "
          "auth=%.2f fades=%u disarms=%u\n",
          (double)(now - lg->start_ns) / 1e9,
          lg->commands_total,
          span_s > 0.0 ? lg->commands / span_s : 0.0,
          arm_name(lg->have_state ? lg->arm_state : GUARDIAN_DISARMED),
          fault_name(lg->fault),
          lg->applied_duty,
          lg->authority,
          lg->fades,
          lg->disarms);
  lg->commands = 0;
  lg->last_summary_ns = now;
}

static void age_without_command(
    supervisor_log_t *lg,
    guardian_supervisor_state_t *st,
    const guardian_config_t *cfg,
    uint32_t session,
    uint32_t sequence,
    float last_requested_duty) {
  guardian_command_msg_t cmd;
  memset(&cmd, 0, sizeof(cmd));
  cmd.hdr.version = GUARDIAN_PROTOCOL_VERSION;
  cmd.hdr.type = GUARDIAN_MSG_COMMAND;
  cmd.hdr.session_id = session;
  cmd.hdr.sequence = sequence;
  cmd.generated_at_ns = guardian_now_ns();
  cmd.echo_generated_at_ns = st->last_packet_ns;
  cmd.requested_duty = last_requested_duty;
  cmd.has_fresh_packet = 0;
  cmd.controller_alive = 1; /* unknown; treat as silent controller → dropout path */

  const int64_t now = guardian_now_ns();
  const guardian_status_msg_t status = guardian_supervise(st, &cmd, now, cfg, 0);
  note_status(lg, &status, "idle", now);
}

int main(int argc, char **argv) {
  int print_chid = 0;
  supervisor_log_t lg;
  memset(&lg, 0, sizeof(lg));
  lg.summary_hz = 1.0;
  for (int i = 1; i < argc; ++i) {
    if (strcmp(argv[i], "--print-chid") == 0) {
      print_chid = 1;
    } else if (strcmp(argv[i], "--verbose") == 0) {
      lg.verbose = 1;
    } else if (strcmp(argv[i], "--summary-hz") == 0 && i + 1 < argc) {
      lg.summary_hz = atof(argv[++i]);
    }
  }

  guardian_channel_t *ch = NULL;
  if (guardian_channel_create(&ch) != 0) {
    perror("guardian_channel_create");
    return 1;
  }

  if (print_chid) {
    printf("%d\n", guardian_channel_id(ch));
    fflush(stdout);
  }

  fprintf(stderr,
          "[supervisor] listening chid=%d (protocol v%u) verbose=%d summary_hz=%.2f\n",
          guardian_channel_id(ch),
          GUARDIAN_PROTOCOL_VERSION,
          lg.verbose,
          lg.summary_hz);

  guardian_config_t cfg = guardian_default_config();
  guardian_supervisor_state_t st;
  guardian_supervisor_reset(&st);
  lg.start_ns = guardian_now_ns();
  lg.last_summary_ns = lg.start_ns;

  uint32_t last_session = 1;
  uint32_t last_sequence = 0;
  float last_requested_duty = 0.0f;
  const int64_t idle_tick_ns = 20 * 1000 * 1000LL; /* 20 ms */

  for (;;) {
    uint8_t buf[sizeof(guardian_command_msg_t)];
    size_t nbytes = 0;
    int rcvid = -1;
    const int rr = guardian_channel_receive(
        ch, buf, sizeof(buf), &nbytes, &rcvid, idle_tick_ns);
    if (rr == 1) {
      if (st.armed_latch || st.applied_duty != 0.0f ||
          st.last_packet_ns != 0) {
        age_without_command(
            &lg, &st, &cfg, last_session, last_sequence, last_requested_duty);
      }
      maybe_summary(&lg, guardian_now_ns());
      continue;
    }
    if (rr != 0) {
      perror("guardian_channel_receive");
      continue;
    }
    if (nbytes < sizeof(guardian_header_t)) {
      guardian_status_msg_t err;
      memset(&err, 0, sizeof(err));
      err.hdr.version = GUARDIAN_PROTOCOL_VERSION;
      err.hdr.type = GUARDIAN_MSG_STATUS;
      err.fault = GUARDIAN_FAULT_OUT_OF_RANGE;
      err.arm_state = GUARDIAN_DISARMED;
      guardian_channel_reply(ch, rcvid, &err, sizeof(err));
      continue;
    }

    const guardian_header_t *hdr = (const guardian_header_t *)buf;
    const int64_t now = guardian_now_ns();
    guardian_status_msg_t status;
    memset(&status, 0, sizeof(status));
    const char *source = NULL;

    if (hdr->type == GUARDIAN_MSG_REARM &&
        nbytes >= sizeof(guardian_command_msg_t)) {
      const guardian_command_msg_t *cmd = (const guardian_command_msg_t *)buf;
      const double info_age_s =
          (double)(now - cmd->echo_generated_at_ns) / 1e9;
      const int ok = guardian_try_rearm(
          &st,
          cmd->requested_duty,
          cmd->has_fresh_packet,
          info_age_s < 0.0 ? 0.0 : info_age_s,
          &cfg);
      if (ok) {
        /* New session is authorized. Leave the previous session rejected. */
        st.last_accepted_session = cmd->hdr.session_id;
        st.last_accepted_sequence = 0;
      }
      last_session = cmd->hdr.session_id;
      last_sequence = cmd->hdr.sequence;
      last_requested_duty = cmd->requested_duty;
      status.hdr = cmd->hdr;
      status.hdr.type = GUARDIAN_MSG_STATUS;
      status.stamped_at_ns = now;
      status.applied_duty = st.applied_duty;
      status.authority = ok ? 1.0f : 0.0f;
      status.arm_state = ok ? GUARDIAN_ARMED : GUARDIAN_DISARMED;
      status.fault = ok ? GUARDIAN_FAULT_NONE : GUARDIAN_FAULT_SUPERVISOR_HOLD;
      source = ok ? "rearm" : "rearm-rejected";
    } else if (hdr->type == GUARDIAN_MSG_DISARM) {
      st.armed_latch = 0;
      st.last_fault = GUARDIAN_FAULT_MANUAL_DISARM;
      st.applied_duty = 0.0f;
      status.hdr = *hdr;
      status.hdr.type = GUARDIAN_MSG_STATUS;
      status.stamped_at_ns = now;
      status.arm_state = GUARDIAN_DISARMED;
      status.fault = GUARDIAN_FAULT_MANUAL_DISARM;
      source = "disarm";
    } else if (hdr->type == GUARDIAN_MSG_COMMAND &&
               nbytes >= sizeof(guardian_command_msg_t)) {
      const guardian_command_msg_t *cmd = (const guardian_command_msg_t *)buf;
      last_session = cmd->hdr.session_id;
      last_sequence = cmd->hdr.sequence;
      last_requested_duty = cmd->requested_duty;
      status = guardian_supervise(&st, cmd, now, &cfg, 0);
      lg.commands += 1;
      lg.commands_total += 1;
      source = "cmd";
    } else {
      status.hdr = *hdr;
      status.hdr.type = GUARDIAN_MSG_STATUS;
      status.stamped_at_ns = now;
      status.arm_state = GUARDIAN_DISARMED;
      status.fault = GUARDIAN_FAULT_OUT_OF_RANGE;
    }

    if (guardian_channel_reply(ch, rcvid, &status, sizeof(status)) != 0) {
      perror("guardian_channel_reply");
    }

    /* Log after the reply so the controller never waits on stderr. */
    if (lg.verbose && source != NULL) {
      fprintf(stderr,
              "[supervisor] %s seq=%u duty=%.3f auth=%.2f %s %s\n",
              source,
              status.hdr.sequence,
              status.applied_duty,
              status.authority,
              arm_name(status.arm_state),
              fault_name(status.fault));
    }
    if (source != NULL) note_status(&lg, &status, source, now);
    maybe_summary(&lg, guardian_now_ns());
  }

  guardian_channel_destroy(ch);
  return 0;
}
