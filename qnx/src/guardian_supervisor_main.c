#include "guardian_ipc.h"
#include "guardian_msg.h"
#include "guardian_policy.h"
#include "guardian_time.h"

#include <stdint.h>
#include <stdio.h>
#include <string.h>

/*
 * guardian_supervisor — sole authorized actuator path.
 *
 * Idle timer: if the controller stops sending, authority still ages out.
 */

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

static void age_without_command(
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

  const guardian_status_msg_t status =
      guardian_supervise(st, &cmd, guardian_now_ns(), cfg, 0);
  static int64_t last_log_ns = 0;
  const int64_t now = guardian_now_ns();
  if (now - last_log_ns > 200000000LL) {
    fprintf(stderr,
            "[supervisor] idle age duty=%.3f auth=%.2f %s %s\n",
            status.applied_duty,
            status.authority,
            arm_name(status.arm_state),
            fault_name(status.fault));
    last_log_ns = now;
  }
}

int main(int argc, char **argv) {
  int print_chid = 0;
  for (int i = 1; i < argc; ++i) {
    if (strcmp(argv[i], "--print-chid") == 0) print_chid = 1;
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
          "[supervisor] listening chid=%d (protocol v%u)\n",
          guardian_channel_id(ch),
          GUARDIAN_PROTOCOL_VERSION);

  guardian_config_t cfg = guardian_default_config();
  guardian_supervisor_state_t st;
  guardian_supervisor_reset(&st);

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
            &st, &cfg, last_session, last_sequence, last_requested_duty);
      }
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
      fprintf(stderr, "[supervisor] REARM %s\n", ok ? "accepted" : "rejected");
    } else if (hdr->type == GUARDIAN_MSG_DISARM) {
      st.armed_latch = 0;
      st.last_fault = GUARDIAN_FAULT_MANUAL_DISARM;
      st.applied_duty = 0.0f;
      status.hdr = *hdr;
      status.hdr.type = GUARDIAN_MSG_STATUS;
      status.stamped_at_ns = now;
      status.arm_state = GUARDIAN_DISARMED;
      status.fault = GUARDIAN_FAULT_MANUAL_DISARM;
      fprintf(stderr, "[supervisor] DISARM\n");
    } else if (hdr->type == GUARDIAN_MSG_COMMAND &&
               nbytes >= sizeof(guardian_command_msg_t)) {
      const guardian_command_msg_t *cmd = (const guardian_command_msg_t *)buf;
      last_session = cmd->hdr.session_id;
      last_sequence = cmd->hdr.sequence;
      last_requested_duty = cmd->requested_duty;
      status = guardian_supervise(&st, cmd, now, &cfg, 0);
      fprintf(stderr,
              "[supervisor] seq=%u duty=%.3f auth=%.2f %s %s\n",
              cmd->hdr.sequence,
              status.applied_duty,
              status.authority,
              arm_name(status.arm_state),
              fault_name(status.fault));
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
  }

  guardian_channel_destroy(ch);
  return 0;
}
