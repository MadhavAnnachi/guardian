#include "guardian_udp.h"

#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

_Static_assert(sizeof(guardian_udp_request_t) == 52, "GUQ1 is 52 bytes");
_Static_assert(sizeof(guardian_udp_response_t) == 40, "GUR1 is 40 bytes");

int guardian_udp_open(guardian_udp_t *u, const char *host_port) {
  u->fd = -1;
  char host[64];
  int port = GUARDIAN_UDP_PORT;
  const char *colon = strrchr(host_port, ':');
  size_t host_len = colon ? (size_t)(colon - host_port) : strlen(host_port);
  if (host_len == 0 || host_len >= sizeof(host)) {
    errno = EINVAL;
    return -1;
  }
  memcpy(host, host_port, host_len);
  host[host_len] = '\0';
  if (colon) port = atoi(colon + 1);
  if (port <= 0 || port > 65535) {
    errno = EINVAL;
    return -1;
  }

  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_port = htons((uint16_t)port);
  if (inet_pton(AF_INET, host, &addr.sin_addr) != 1) {
    errno = EINVAL;
    return -1;
  }

  const int fd = socket(AF_INET, SOCK_DGRAM, 0);
  if (fd < 0) return -1;
  /* connect() pins the peer: datagrams from anyone else are dropped. */
  if (connect(fd, (const struct sockaddr *)&addr, sizeof(addr)) != 0) {
    close(fd);
    return -1;
  }
  const int fl = fcntl(fd, F_GETFL, 0);
  if (fl < 0 || fcntl(fd, F_SETFL, fl | O_NONBLOCK) != 0) {
    close(fd);
    return -1;
  }
  u->fd = fd;
  return 0;
}

void guardian_udp_close(guardian_udp_t *u) {
  if (u->fd >= 0) close(u->fd);
  u->fd = -1;
}

int guardian_udp_send_request(guardian_udp_t *u, const guardian_udp_request_t *req) {
  const ssize_t n = send(u->fd, req, sizeof(*req), 0);
  return n == (ssize_t)sizeof(*req) ? 0 : -1;
}

int guardian_udp_poll_response(
    guardian_udp_t *u,
    uint32_t session_id,
    guardian_udp_response_t *out) {
  int got = 0;
  /* A Wi-Fi stall can release hundreds of queued datagrams at once. Drain the
   * whole backlog in one tick (EAGAIN ends the loop early, so the bound only
   * matters in a burst) so the newest echo wins immediately and age recovers. */
  for (int i = 0; i < 1024; ++i) {
    guardian_udp_response_t r;
    const ssize_t n = recv(u->fd, &r, sizeof(r), 0);
    if (n < 0) {
      /* EAGAIN: drained. ECONNREFUSED: lab not listening (ICMP); keep going. */
      if (errno == EAGAIN || errno == EWOULDBLOCK) break;
      continue;
    }
    if (n != (ssize_t)sizeof(r) || r.magic != GUARDIAN_UDP_RESPONSE_MAGIC ||
        r.session_id != session_id) {
      continue;
    }
    /* Keep the newest echo; reordered datagrams must not roll age back. */
    if (got == 0 || r.echo_generated_at_ns >= out->echo_generated_at_ns) {
      *out = r;
    }
    got += 1;
  }
  return got;
}
