#ifndef GUARDIAN_IPC_H
#define GUARDIAN_IPC_H

#include "guardian_msg.h"

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct guardian_channel guardian_channel_t;
typedef struct guardian_connection guardian_connection_t;

/* Server-side channel (supervisor). */
int guardian_channel_create(guardian_channel_t **out);
void guardian_channel_destroy(guardian_channel_t *ch);
int guardian_channel_id(const guardian_channel_t *ch);

/*
 * Wait for a message.
 * timeout_ns < 0 waits forever; 0 polls; >0 bounds the wait.
 * Returns 0 on message, 1 on timeout, -1 on error.
 * On success: *rcvid set, buf filled, *nbytes set.
 */
int guardian_channel_receive(
    guardian_channel_t *ch,
    void *buf,
    size_t buf_cap,
    size_t *nbytes,
    int *rcvid,
    int64_t timeout_ns);

int guardian_channel_reply(
    guardian_channel_t *ch,
    int rcvid,
    const void *buf,
    size_t nbytes);

/* Client-side connection (controller -> supervisor). */
int guardian_connect(int channel_id, guardian_connection_t **out);
void guardian_disconnect(guardian_connection_t *conn);

/* Send and wait for reply. timeout_ns <= 0 means wait forever. */
int guardian_send(
    guardian_connection_t *conn,
    const void *tx,
    size_t tx_len,
    void *rx,
    size_t rx_cap,
    size_t *rx_len,
    int64_t timeout_ns);

#ifdef __cplusplus
}
#endif

#endif /* GUARDIAN_IPC_H */
