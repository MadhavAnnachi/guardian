#include "guardian_policy.h"

#include <math.h>

static float clampf(float v, float lo, float hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

static float slew(float cur, float target, float limit) {
  const float d = target - cur;
  if (fabsf(d) <= limit) return target;
  return cur + copysignf(limit, d);
}

guardian_config_t guardian_default_config(void) {
  guardian_config_t cfg;
  cfg.t_fade_s = 0.080;
  cfg.t_off_s = 0.250;
  cfg.duty_limit = 0.85f;
  cfg.slew_limit = 0.08f;
  cfg.rearm_neutral = 0.05f;
  return cfg;
}

void guardian_supervisor_reset(guardian_supervisor_state_t *st) {
  st->armed_latch = 0;
  st->last_accepted_session = 0;
  st->last_accepted_sequence = 0;
  st->applied_duty = 0.0f;
  st->last_packet_ns = 0;
  st->last_fault = GUARDIAN_FAULT_NONE;
  st->last_authority = 0.0f;
  st->last_arm_state = GUARDIAN_DISARMED;
  st->dropout_started_ns = 0;
  st->zeroed_at_ns = 0;
}

float guardian_authority_from_age(double age_s, double t_fade_s, double t_off_s) {
  if (!isfinite(age_s) || age_s < 0.0) return 0.0f;
  if (age_s <= t_fade_s) return 1.0f;
  if (age_s >= t_off_s) return 0.0f;
  return (float)(1.0 - (age_s - t_fade_s) / (t_off_s - t_fade_s));
}

guardian_arm_state_t guardian_arm_from_authority(float authority, guardian_fault_t fault) {
  if (fault != GUARDIAN_FAULT_NONE && fault != GUARDIAN_FAULT_STALE_INFO) {
    return GUARDIAN_DISARMED;
  }
  if (authority <= 0.0f) return GUARDIAN_DISARMED;
  if (authority < 1.0f) return GUARDIAN_FADING;
  return GUARDIAN_ARMED;
}

guardian_status_msg_t guardian_supervise(
    guardian_supervisor_state_t *st,
    const guardian_command_msg_t *cmd,
    int64_t now_ns,
    const guardian_config_t *cfg,
    int force_disarm) {
  guardian_fault_t fault = GUARDIAN_FAULT_NONE;
  float authority = 0.0f;

  if (force_disarm) {
    st->armed_latch = 0;
    fault = GUARDIAN_FAULT_MANUAL_DISARM;
  } else if (!cmd->controller_alive) {
    st->armed_latch = 0;
    fault = GUARDIAN_FAULT_CONTROLLER_DEAD;
  } else if (!cmd->has_fresh_packet) {
    if (st->last_packet_ns == 0) {
      fault = GUARDIAN_FAULT_DROPOUT;
      authority = 0.0f;
    } else {
      const double arrival_age_s =
          (double)(now_ns - st->last_packet_ns) / 1e9;
      authority = guardian_authority_from_age(
          arrival_age_s, cfg->t_fade_s, cfg->t_off_s);
      fault = (authority <= 0.0f) ? GUARDIAN_FAULT_DROPOUT
                                 : GUARDIAN_FAULT_STALE_INFO;
      if (fault == GUARDIAN_FAULT_DROPOUT && st->dropout_started_ns == 0) {
        st->dropout_started_ns = now_ns;
      }
    }
    if (authority <= 0.0f) st->armed_latch = 0;
  } else {
    st->last_packet_ns = now_ns;
    if (st->last_accepted_session != 0 &&
        cmd->hdr.session_id != st->last_accepted_session) {
      fault = GUARDIAN_FAULT_BAD_SESSION;
      st->armed_latch = 0;
      authority = 0.0f;
    } else if (st->last_accepted_sequence != 0 &&
               cmd->hdr.sequence <= st->last_accepted_sequence) {
      fault = GUARDIAN_FAULT_BAD_SEQUENCE;
      authority = 0.0f;
    } else if (!isfinite(cmd->requested_duty)) {
      fault = GUARDIAN_FAULT_OUT_OF_RANGE;
      st->armed_latch = 0;
      authority = 0.0f;
    } else {
      const double info_age_s =
          (double)(now_ns - cmd->echo_generated_at_ns) / 1e9;
      authority = guardian_authority_from_age(
          info_age_s < 0.0 ? 0.0 : info_age_s, cfg->t_fade_s, cfg->t_off_s);
      if (authority <= 0.0f) {
        fault = GUARDIAN_FAULT_STALE_INFO;
        st->armed_latch = 0;
      } else if (!st->armed_latch) {
        fault = GUARDIAN_FAULT_SUPERVISOR_HOLD;
        authority = 0.0f;
      } else {
        st->last_accepted_sequence = cmd->hdr.sequence;
        st->last_accepted_session = cmd->hdr.session_id;
        if (authority < 1.0f) fault = GUARDIAN_FAULT_STALE_INFO;
      }
    }
  }

  const float limited =
      clampf(cmd->requested_duty, -cfg->duty_limit, cfg->duty_limit);
  const float target = st->armed_latch ? limited * authority : 0.0f;
  st->applied_duty = slew(st->applied_duty, target, cfg->slew_limit);
  st->last_authority = authority;
  st->last_fault = fault;
  st->last_arm_state = guardian_arm_from_authority(authority, fault);

  if (fabsf(st->applied_duty) < 1e-4f && fault != GUARDIAN_FAULT_NONE &&
      st->zeroed_at_ns == 0) {
    st->zeroed_at_ns = now_ns;
  }
  if (fabsf(st->applied_duty) >= 1e-4f) {
    st->zeroed_at_ns = 0;
  }

  guardian_status_msg_t status;
  status.hdr.version = GUARDIAN_PROTOCOL_VERSION;
  status.hdr.type = GUARDIAN_MSG_STATUS;
  status.hdr.session_id = cmd->hdr.session_id;
  status.hdr.sequence = cmd->hdr.sequence;
  status.stamped_at_ns = now_ns;
  status.applied_duty = st->applied_duty;
  status.authority = st->last_authority;
  status.arm_state = (uint32_t)st->last_arm_state;
  status.fault = (uint32_t)st->last_fault;
  return status;
}

int guardian_try_rearm(
    guardian_supervisor_state_t *st,
    float requested_duty,
    int has_fresh_packet,
    double info_age_s,
    const guardian_config_t *cfg) {
  const int near_neutral = fabsf(requested_duty) < cfg->rearm_neutral;
  const int fresh =
      has_fresh_packet && isfinite(info_age_s) && info_age_s <= cfg->t_fade_s;
  if (!near_neutral || !fresh) return 0;
  st->armed_latch = 1;
  st->last_fault = GUARDIAN_FAULT_NONE;
  st->dropout_started_ns = 0;
  st->zeroed_at_ns = 0;
  return 1;
}
