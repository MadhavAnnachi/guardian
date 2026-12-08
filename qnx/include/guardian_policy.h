#ifndef GUARDIAN_POLICY_H
#define GUARDIAN_POLICY_H

#include "guardian_msg.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct guardian_config {
  double t_fade_s;
  double t_off_s;
  float duty_limit;
  float slew_limit;
  float rearm_neutral;
} guardian_config_t;

typedef struct guardian_supervisor_state {
  int armed_latch;
  uint32_t last_accepted_session;
  uint32_t last_accepted_sequence;
  float applied_duty;
  int64_t last_packet_ns;
  guardian_fault_t last_fault;
  float last_authority;
  guardian_arm_state_t last_arm_state;
  int64_t dropout_started_ns;
  int64_t zeroed_at_ns;
} guardian_supervisor_state_t;

guardian_config_t guardian_default_config(void);
void guardian_supervisor_reset(guardian_supervisor_state_t *st);

float guardian_authority_from_age(double age_s, double t_fade_s, double t_off_s);
guardian_arm_state_t guardian_arm_from_authority(float authority, guardian_fault_t fault);

guardian_status_msg_t guardian_supervise(
    guardian_supervisor_state_t *st,
    const guardian_command_msg_t *cmd,
    int64_t now_ns,
    const guardian_config_t *cfg,
    int force_disarm);

int guardian_try_rearm(
    guardian_supervisor_state_t *st,
    float requested_duty,
    int has_fresh_packet,
    double info_age_s,
    const guardian_config_t *cfg);

#ifdef __cplusplus
}
#endif

#endif /* GUARDIAN_POLICY_H */
