#ifndef GUARDIAN_MSG_H
#define GUARDIAN_MSG_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define GUARDIAN_PROTOCOL_VERSION 1u

typedef enum guardian_arm_state {
  GUARDIAN_ARMED = 1,
  GUARDIAN_FADING = 2,
  GUARDIAN_DISARMED = 3
} guardian_arm_state_t;

typedef enum guardian_fault {
  GUARDIAN_FAULT_NONE = 0,
  GUARDIAN_FAULT_STALE_INFO = 1,
  GUARDIAN_FAULT_DROPOUT = 2,
  GUARDIAN_FAULT_BAD_SEQUENCE = 3,
  GUARDIAN_FAULT_BAD_SESSION = 4,
  GUARDIAN_FAULT_OUT_OF_RANGE = 5,
  GUARDIAN_FAULT_CONTROLLER_DEAD = 6,
  GUARDIAN_FAULT_SUPERVISOR_HOLD = 7,
  GUARDIAN_FAULT_MANUAL_DISARM = 8
} guardian_fault_t;

typedef enum guardian_msg_type {
  GUARDIAN_MSG_COMMAND = 1,   /* rt -> supervisor: requested duty */
  GUARDIAN_MSG_PULSE_TICK = 2,
  GUARDIAN_MSG_REARM = 3,
  GUARDIAN_MSG_DISARM = 4,
  GUARDIAN_MSG_STATUS = 5,    /* supervisor -> requester reply */
  GUARDIAN_MSG_IO_OUTPUT = 6  /* supervisor -> io / pico framing */
} guardian_msg_type_t;

#pragma pack(push, 1)
typedef struct guardian_header {
  uint32_t version;
  uint32_t type;
  uint32_t session_id;
  uint32_t sequence;
} guardian_header_t;

/* Controller asks supervisor to authorize an actuator command. */
typedef struct guardian_command_msg {
  guardian_header_t hdr;
  int64_t generated_at_ns;     /* CLOCK_MONOTONIC */
  int64_t echo_generated_at_ns;/* echoed remote sample stamp */
  float requested_duty;        /* [-1, 1] */
  uint8_t has_fresh_packet;
  uint8_t controller_alive;
  uint8_t _pad[2];
} guardian_command_msg_t;

typedef struct guardian_status_msg {
  guardian_header_t hdr;
  int64_t stamped_at_ns;
  float applied_duty;
  float authority;
  uint32_t arm_state; /* guardian_arm_state_t */
  uint32_t fault;     /* guardian_fault_t */
} guardian_status_msg_t;

/* Framing toward Pico (ASCII also exists; this is the binary twin). */
typedef struct guardian_io_output_msg {
  guardian_header_t hdr;
  int64_t stamped_at_ns;
  float applied_duty;
  uint32_t arm_state;
  uint32_t fault;
} guardian_io_output_msg_t;
#pragma pack(pop)

#ifdef __cplusplus
}
#endif

#endif /* GUARDIAN_MSG_H */
