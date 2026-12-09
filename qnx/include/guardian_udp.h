#ifndef GUARDIAN_UDP_H
#define GUARDIAN_UDP_H

/*
 * UDP link between guardian_rt (Pi) and the laptop simulator / dashboard.
 *
 * One datagram each way per control tick. Packed little-endian.
 *   rt -> lab: guardian_udp_request_t  ("GUQ1", 52 bytes)
 *   lab -> rt: guardian_udp_response_t ("GUR1", 40 bytes)
 *
 * The lab echoes generated_at_ns untouched, so information age is measured
 * on the Pi's own CLOCK_MONOTONIC without synchronized clocks.
 */

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define GUARDIAN_UDP_PORT 47470
#define GUARDIAN_UDP_REQUEST_MAGIC 0x31515547u  /* "GUQ1" */
#define GUARDIAN_UDP_RESPONSE_MAGIC 0x31525547u /* "GUR1" */

/* Request flags. */
#define GUARDIAN_UDP_FLAG_ANGLE_FROM_LAB 0x1u /* no encoder yet: lab owns the angle */
#define GUARDIAN_UDP_FLAG_SUPERVISOR_DOWN 0x2u /* last MsgSend to supervisor failed */

#pragma pack(push, 1)
typedef struct guardian_udp_request {
  uint32_t magic;
  uint32_t session_id;
  uint32_t sequence;
  uint32_t flags;
  int64_t generated_at_ns; /* rt CLOCK_MONOTONIC; echoed by the lab */
  float requested_duty;
  float applied_duty;      /* last supervisor STATUS */
  float authority;
  uint32_t arm_state;      /* guardian_arm_state_t */
  uint32_t fault;          /* guardian_fault_t */
  float info_age_ms;       /* now - newest echoed stamp, as fed to supervisor */
  float paddle_angle;      /* measured angle, or echo of lab angle */
} guardian_udp_request_t;

typedef struct guardian_udp_response {
  uint32_t magic;
  uint32_t session_id;     /* echo of request session */
  uint32_t sequence;       /* echo of request sequence */
  uint32_t rearm_token;    /* bumps when the operator asks for re-arm */
  uint32_t disarm_token;   /* bumps when the operator asks for disarm */
  int64_t echo_generated_at_ns;
  float contact_force;
  float paddle_angle;      /* angle the force was computed at */
  float wall_position;
} guardian_udp_response_t;
#pragma pack(pop)

typedef struct guardian_udp {
  int fd;
} guardian_udp_t;

/* "a.b.c.d:port" (port optional, default GUARDIAN_UDP_PORT). Non-blocking. */
int guardian_udp_open(guardian_udp_t *u, const char *host_port);
void guardian_udp_close(guardian_udp_t *u);

/* Returns 0 on send, -1 on error (errors are expected while the lab is down). */
int guardian_udp_send_request(guardian_udp_t *u, const guardian_udp_request_t *req);

/*
 * Drain the socket. Keeps the newest well-formed response for session_id.
 * Returns the number of matching responses read (0 if none).
 */
int guardian_udp_poll_response(
    guardian_udp_t *u,
    uint32_t session_id,
    guardian_udp_response_t *out);

#ifdef __cplusplus
}
#endif

#endif /* GUARDIAN_UDP_H */
