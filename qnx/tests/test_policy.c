#include "guardian_policy.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

static int failures = 0;

static void expect_true(const char *name, int cond) {
  if (!cond) {
    fprintf(stderr, "FAIL: %s\n", name);
    failures += 1;
  } else {
    printf("ok: %s\n", name);
  }
}

static void expect_near(const char *name, float got, float want, float eps) {
  expect_true(name, fabsf(got - want) <= eps);
}

int main(void) {
  expect_near("auth@0", guardian_authority_from_age(0.0, 0.08, 0.25), 1.0f, 1e-6f);
  expect_near(
      "auth@fade", guardian_authority_from_age(0.08, 0.08, 0.25), 1.0f, 1e-6f);
  expect_near(
      "auth@mid", guardian_authority_from_age(0.165, 0.08, 0.25), 0.5f, 1e-5f);
  expect_near(
      "auth@off", guardian_authority_from_age(0.25, 0.08, 0.25), 0.0f, 1e-6f);

  guardian_config_t cfg = guardian_default_config();
  guardian_supervisor_state_t st;
  guardian_supervisor_reset(&st);
  st.armed_latch = 1;
  st.last_accepted_session = 1;
  st.last_accepted_sequence = 10;
  st.last_packet_ns = 1000000000LL;
  st.applied_duty = 0.4f;

  guardian_command_msg_t cmd;
  memset(&cmd, 0, sizeof(cmd));
  cmd.hdr.version = GUARDIAN_PROTOCOL_VERSION;
  cmd.hdr.type = GUARDIAN_MSG_COMMAND;
  cmd.hdr.session_id = 1;
  cmd.hdr.sequence = 11;
  cmd.generated_at_ns = 1100000000LL;
  cmd.echo_generated_at_ns = 1090000000LL;
  cmd.requested_duty = 0.4f;
  cmd.has_fresh_packet = 0;
  cmd.controller_alive = 0;

  guardian_status_msg_t status =
      guardian_supervise(&st, &cmd, 1100000000LL, &cfg, 0);
  expect_true(
      "controller death fault",
      status.fault == GUARDIAN_FAULT_CONTROLLER_DEAD);
  expect_true("controller death disarms", status.arm_state == GUARDIAN_DISARMED);

  guardian_supervisor_reset(&st);
  st.armed_latch = 1;
  st.last_accepted_session = 2;
  st.last_accepted_sequence = 5;
  cmd.hdr.session_id = 1;
  cmd.hdr.sequence = 6;
  cmd.has_fresh_packet = 1;
  cmd.controller_alive = 1;
  cmd.echo_generated_at_ns = 1995000000LL;
  status = guardian_supervise(&st, &cmd, 2000000000LL, &cfg, 0);
  expect_true("bad session", status.fault == GUARDIAN_FAULT_BAD_SESSION);
  expect_true("bad session clears latch", st.armed_latch == 0);

  guardian_supervisor_reset(&st);
  expect_true(
      "rearm rejects non-neutral",
      guardian_try_rearm(&st, 0.4f, 1, 0.01, &cfg) == 0);
  expect_true(
      "rearm accepts fresh neutral",
      guardian_try_rearm(&st, 0.01f, 1, 0.01, &cfg) == 1);

  return failures ? 1 : 0;
}
