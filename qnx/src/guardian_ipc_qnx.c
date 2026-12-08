#if defined(__QNX__)

#include "guardian_ipc.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <sys/neutrino.h>
#include <time.h>

struct guardian_channel {
  int chid;
};

struct guardian_connection {
  int coid;
};

int guardian_channel_create(guardian_channel_t **out) {
  guardian_channel_t *ch = calloc(1, sizeof(*ch));
  if (!ch) return -1;
  ch->chid = ChannelCreate(0);
  if (ch->chid < 0) {
    free(ch);
    return -1;
  }
  *out = ch;
  return 0;
}

void guardian_channel_destroy(guardian_channel_t *ch) {
  if (!ch) return;
  ChannelDestroy(ch->chid);
  free(ch);
}

int guardian_channel_id(const guardian_channel_t *ch) {
  return ch ? ch->chid : -1;
}

int guardian_channel_receive(
    guardian_channel_t *ch,
    void *buf,
    size_t buf_cap,
    size_t *nbytes,
    int *rcvid,
    int64_t timeout_ns) {
  if (!ch || !buf || !nbytes || !rcvid) return -1;

  if (timeout_ns >= 0) {
    struct timespec ts;
    ts.tv_sec = (time_t)(timeout_ns / 1000000000LL);
    ts.tv_nsec = (long)(timeout_ns % 1000000000LL);
    if (TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, NULL, &ts, NULL) !=
        0) {
      return -1;
    }
  }

  const int id = MsgReceive(ch->chid, buf, buf_cap, NULL);
  if (id < 0) {
    if (errno == ETIMEDOUT) return 1;
    return -1;
  }
  *rcvid = id;
  *nbytes = buf_cap;
  return 0;
}

int guardian_channel_reply(
    guardian_channel_t *ch,
    int rcvid,
    const void *buf,
    size_t nbytes) {
  (void)ch;
  return MsgReply(rcvid, 0, buf, nbytes) == 0 ? 0 : -1;
}

int guardian_connect(int channel_id, guardian_connection_t **out) {
  guardian_connection_t *c = calloc(1, sizeof(*c));
  if (!c) return -1;
  c->coid = ConnectAttach(0, 0, channel_id, _NTO_SIDE_CHANNEL, 0);
  if (c->coid < 0) {
    free(c);
    return -1;
  }
  *out = c;
  return 0;
}

void guardian_disconnect(guardian_connection_t *conn) {
  if (!conn) return;
  ConnectDetach(conn->coid);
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
    struct timespec ts;
    ts.tv_sec = (time_t)(timeout_ns / 1000000000LL);
    ts.tv_nsec = (long)(timeout_ns % 1000000000LL);
    /* Bound the send so a wedged supervisor cannot stall the controller forever. */
    if (TimerTimeout(
            CLOCK_MONOTONIC,
            _NTO_TIMEOUT_SEND | _NTO_TIMEOUT_REPLY,
            NULL,
            &ts,
            NULL) != 0) {
      return -1;
    }
  }

  const int n = MsgSend(conn->coid, tx, tx_len, rx, rx_cap);
  if (n < 0) return -1;
  if (rx_len) *rx_len = (size_t)n;
  return 0;
}

#endif /* __QNX__ */
