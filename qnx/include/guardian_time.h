#ifndef GUARDIAN_TIME_H
#define GUARDIAN_TIME_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Monotonic timestamp in nanoseconds. */
int64_t guardian_now_ns(void);

/* Sleep until an absolute monotonic deadline (ns). Returns lateness ns (>=0). */
int64_t guardian_sleep_until_ns(int64_t deadline_ns);

#ifdef __cplusplus
}
#endif

#endif /* GUARDIAN_TIME_H */
