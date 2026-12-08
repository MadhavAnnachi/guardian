#include "guardian_time.h"

#include <errno.h>
#include <time.h>

#if defined(__QNX__)
#include <sys/neutrino.h>
#endif

int64_t guardian_now_ns(void) {
  struct timespec ts;
#if defined(CLOCK_MONOTONIC)
  clock_gettime(CLOCK_MONOTONIC, &ts);
#else
  clock_gettime(CLOCK_REALTIME, &ts);
#endif
  return (int64_t)ts.tv_sec * 1000000000LL + (int64_t)ts.tv_nsec;
}

int64_t guardian_sleep_until_ns(int64_t deadline_ns) {
  const int64_t now = guardian_now_ns();
  if (deadline_ns <= now) return now - deadline_ns;

  struct timespec ts;
  ts.tv_sec = (time_t)(deadline_ns / 1000000000LL);
  ts.tv_nsec = (long)(deadline_ns % 1000000000LL);
#if defined(CLOCK_MONOTONIC)
  while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &ts, NULL) != 0) {
    /* retry on EINTR */
  }
#else
  {
    const int64_t delay = deadline_ns - guardian_now_ns();
    if (delay > 0) {
      struct timespec rel;
      rel.tv_sec = (time_t)(delay / 1000000000LL);
      rel.tv_nsec = (long)(delay % 1000000000LL);
      nanosleep(&rel, NULL);
    }
  }
#endif
  {
    const int64_t wake = guardian_now_ns();
    return wake > deadline_ns ? wake - deadline_ns : 0;
  }
}
