#if !defined(__QNX__)

#include "guardian_ipc.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#define GUARDIAN_HOST_SOCK "/tmp/guardian_supervisor.sock"

struct guardian_channel {
  int listen_fd;
  int client_fd;
  char path[108];
};

struct guardian_connection {
  int fd;
};

static int set_cloexec(int fd) {
  const int flags = fcntl(fd, F_GETFD);
  if (flags < 0) return -1;
  return fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
}

static int read_full(int fd, void *buf, size_t n) {
  uint8_t *p = buf;
  size_t got = 0;
  while (got < n) {
    const ssize_t r = recv(fd, p + got, n - got, 0);
    if (r == 0) {
      errno = ECONNRESET;
      return -1;
    }
    if (r < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    got += (size_t)r;
  }
  return 0;
}

static int write_full(int fd, const void *buf, size_t n) {
  const uint8_t *p = buf;
  size_t sent = 0;
  while (sent < n) {
    const ssize_t w = send(fd, p + sent, n - sent, 0);
    if (w < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    sent += (size_t)w;
  }
  return 0;
}

int guardian_channel_create(guardian_channel_t **out) {
  guardian_channel_t *ch = calloc(1, sizeof(*ch));
  if (!ch) return -1;
  snprintf(ch->path, sizeof(ch->path), "%s", GUARDIAN_HOST_SOCK);
  unlink(ch->path);
  ch->client_fd = -1;

  ch->listen_fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (ch->listen_fd < 0) {
    free(ch);
    return -1;
  }
  set_cloexec(ch->listen_fd);

  struct sockaddr_un addr;
  memset(&addr, 0, sizeof(addr));
  addr.sun_family = AF_UNIX;
  snprintf(addr.sun_path, sizeof(addr.sun_path), "%s", ch->path);
  if (bind(ch->listen_fd, (struct sockaddr *)&addr, sizeof(addr)) != 0 ||
      listen(ch->listen_fd, 1) != 0) {
    close(ch->listen_fd);
    free(ch);
    return -1;
  }
  *out = ch;
  return 0;
}

void guardian_channel_destroy(guardian_channel_t *ch) {
  if (!ch) return;
  if (ch->client_fd >= 0) close(ch->client_fd);
  close(ch->listen_fd);
  unlink(ch->path);
  free(ch);
}

int guardian_channel_id(const guardian_channel_t *ch) {
  return ch ? 1 : -1;
}

int guardian_channel_receive(
    guardian_channel_t *ch,
    void *buf,
    size_t buf_cap,
    size_t *nbytes,
    int *rcvid,
    int64_t timeout_ns) {
  if (!ch || !buf || !nbytes || !rcvid) return -1;

  const int timeout_ms =
      (timeout_ns < 0) ? -1 : (int)(timeout_ns / 1000000LL);

  if (ch->client_fd < 0) {
    for (;;) {
      struct pollfd pfd = {.fd = ch->listen_fd, .events = POLLIN};
      const int pr = poll(&pfd, 1, timeout_ms);
      if (pr == 0) return 1;
      if (pr < 0) {
        if (errno == EINTR) continue;
        return -1;
      }
      ch->client_fd = accept(ch->listen_fd, NULL, NULL);
      if (ch->client_fd < 0) {
        if (errno == EINTR) continue;
        return -1;
      }
      set_cloexec(ch->client_fd);
      break;
    }
  }

  for (;;) {
    struct pollfd pfd = {.fd = ch->client_fd, .events = POLLIN};
    const int pr = poll(&pfd, 1, timeout_ms);
    if (pr == 0) return 1;
    if (pr < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    break;
  }

  uint32_t len = 0;
  if (read_full(ch->client_fd, &len, sizeof(len)) != 0) {
    close(ch->client_fd);
    ch->client_fd = -1;
    return -1;
  }
  if (len > buf_cap) {
    errno = EMSGSIZE;
    return -1;
  }
  if (read_full(ch->client_fd, buf, len) != 0) {
    close(ch->client_fd);
    ch->client_fd = -1;
    return -1;
  }
  *nbytes = len;
  *rcvid = ch->client_fd;
  return 0;
}

int guardian_channel_reply(
    guardian_channel_t *ch,
    int rcvid,
    const void *buf,
    size_t nbytes) {
  (void)ch;
  uint32_t len = (uint32_t)nbytes;
  if (write_full(rcvid, &len, sizeof(len)) != 0) return -1;
  if (nbytes > 0 && write_full(rcvid, buf, nbytes) != 0) return -1;
  return 0;
}

int guardian_connect(int channel_id, guardian_connection_t **out) {
  (void)channel_id;
  guardian_connection_t *c = calloc(1, sizeof(*c));
  if (!c) return -1;

  for (int i = 0; i < 100; ++i) {
    c->fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (c->fd < 0) {
      free(c);
      return -1;
    }
    set_cloexec(c->fd);

    struct sockaddr_un addr;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    snprintf(addr.sun_path, sizeof(addr.sun_path), "%s", GUARDIAN_HOST_SOCK);
    if (connect(c->fd, (struct sockaddr *)&addr, sizeof(addr)) == 0) {
      *out = c;
      return 0;
    }
    close(c->fd);
    {
      struct timespec delay = {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000L};
      nanosleep(&delay, NULL);
    }
  }
  free(c);
  return -1;
}

void guardian_disconnect(guardian_connection_t *conn) {
  if (!conn) return;
  close(conn->fd);
  free(conn);
}

int guardian_send(
    guardian_connection_t *conn,
    const void *tx,
    size_t tx_len,
    void *rx,
    size_t rx_cap,
    size_t *rx_len,
    int64_t timeout_ns) {
  if (!conn || !tx) return -1;

  if (timeout_ns > 0) {
    const int timeout_ms = (int)(timeout_ns / 1000000LL);
    struct timeval tv;
    tv.tv_sec = timeout_ms / 1000;
    tv.tv_usec = (timeout_ms % 1000) * 1000;
    setsockopt(conn->fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(conn->fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
  }

  uint32_t len = (uint32_t)tx_len;
  if (write_full(conn->fd, &len, sizeof(len)) != 0) return -1;
  if (write_full(conn->fd, tx, tx_len) != 0) return -1;

  uint32_t rlen = 0;
  if (read_full(conn->fd, &rlen, sizeof(rlen)) != 0) return -1;
  if (rlen > rx_cap) {
    errno = EMSGSIZE;
    return -1;
  }
  if (rlen > 0 && read_full(conn->fd, rx, rlen) != 0) return -1;
  if (rx_len) *rx_len = rlen;
  return 0;
}

#endif /* !__QNX__ */
