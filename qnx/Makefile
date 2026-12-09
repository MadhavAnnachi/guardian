# Guardian QNX / host build
#
# Linux (dev harness):
#   make host
#   make test
#   make demo          # supervisor + rt wall demo
#   make demo-dropout
#
# QNX 8.0 Pi, native (gcc on target):
#   make pi
#
# QNX SDP 8.0 (on a machine with q++):
#   make qnx
#   # or: make qnx QNX_ARCH=aarch64le

CC ?= gcc
CFLAGS ?= -std=c11 -Wall -Wextra -Werror -O2 -Iinclude -D_POSIX_C_SOURCE=200809L
LDFLAGS ?= -lm -lpthread

SRC_COMMON = src/guardian_policy.c src/guardian_time.c
SRC_HOST_IPC = src/guardian_ipc_host.c
SRC_QNX_IPC = src/guardian_ipc_qnx.c

.PHONY: all host qnx pi test demo demo-dropout demo-death clean

all: host test

host: bin/guardian_supervisor bin/guardian_rt bin/test_policy

bin:
	mkdir -p bin

bin/guardian_supervisor: $(SRC_COMMON) $(SRC_HOST_IPC) src/guardian_supervisor_main.c | bin
	$(CC) $(CFLAGS) -o $@ $(SRC_COMMON) $(SRC_HOST_IPC) src/guardian_supervisor_main.c $(LDFLAGS)

bin/guardian_rt: $(SRC_COMMON) $(SRC_HOST_IPC) src/guardian_rt_main.c | bin
	$(CC) $(CFLAGS) -o $@ $(SRC_COMMON) $(SRC_HOST_IPC) src/guardian_rt_main.c $(LDFLAGS)

bin/test_policy: src/guardian_policy.c tests/test_policy.c | bin
	$(CC) $(CFLAGS) -o $@ src/guardian_policy.c tests/test_policy.c $(LDFLAGS)

test: bin/test_policy
	./bin/test_policy

define run-demo
	@rm -f /tmp/guardian_supervisor.sock /tmp/guardian_supervisor.pid
	./bin/guardian_supervisor > /tmp/guardian_supervisor.log 2>&1 & echo $$! > /tmp/guardian_supervisor.pid
	@sleep 0.2
	./bin/guardian_rt --demo $(1) --hz 100; status=$$?; \
	  kill `cat /tmp/guardian_supervisor.pid` >/dev/null 2>&1 || true; \
	  wait `cat /tmp/guardian_supervisor.pid` >/dev/null 2>&1 || true; \
	  rm -f /tmp/guardian_supervisor.pid /tmp/guardian_supervisor.sock; \
	  exit $$status
endef

demo: host
	$(call run-demo,wall)

demo-dropout: host
	$(call run-demo,dropout)

demo-death: host
	$(call run-demo,death)

# Native build on the QNX 8.0 Pi itself (its gcc is QNX clang; no qcc/q++).
#   make pi
PI_CC ?= gcc
PI_LDFLAGS ?= -lm

pi: bin/pi/guardian_supervisor bin/pi/guardian_rt bin/pi/test_policy

bin/pi:
	mkdir -p bin/pi

bin/pi/guardian_supervisor: $(SRC_COMMON) $(SRC_QNX_IPC) src/guardian_supervisor_main.c | bin/pi
	$(PI_CC) $(CFLAGS) -o $@ $(SRC_COMMON) $(SRC_QNX_IPC) src/guardian_supervisor_main.c $(PI_LDFLAGS)

bin/pi/guardian_rt: $(SRC_COMMON) $(SRC_QNX_IPC) src/guardian_rt_main.c | bin/pi
	$(PI_CC) $(CFLAGS) -o $@ $(SRC_COMMON) $(SRC_QNX_IPC) src/guardian_rt_main.c $(PI_LDFLAGS)

bin/pi/test_policy: src/guardian_policy.c tests/test_policy.c | bin/pi
	$(PI_CC) $(CFLAGS) -o $@ src/guardian_policy.c tests/test_policy.c $(PI_LDFLAGS)

# Cross/native QNX build when SDP is available.
QNX_ARCH ?= aarch64le
QCC ?= q++
QNX_CFLAGS = -Vgcc_nto$(QNX_ARCH) -std=c++17 -Wall -Wextra -O2 -Iinclude

qnx: bin/qnx/guardian_supervisor bin/qnx/guardian_rt

bin/qnx:
	mkdir -p bin/qnx

bin/qnx/guardian_supervisor: $(SRC_COMMON) $(SRC_QNX_IPC) src/guardian_supervisor_main.c | bin/qnx
	$(QCC) $(QNX_CFLAGS) -o $@ $(SRC_COMMON) $(SRC_QNX_IPC) src/guardian_supervisor_main.c

bin/qnx/guardian_rt: $(SRC_COMMON) $(SRC_QNX_IPC) src/guardian_rt_main.c | bin/qnx
	$(QCC) $(QNX_CFLAGS) -o $@ $(SRC_COMMON) $(SRC_QNX_IPC) src/guardian_rt_main.c

clean:
	rm -rf bin /tmp/guardian_supervisor.sock /tmp/guardian_supervisor.pid /tmp/guardian_supervisor.log
