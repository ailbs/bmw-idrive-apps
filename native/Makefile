# SPDX-License-Identifier: GPL-3.0-or-later
OUT = ../dist/native
ZIG ?= zig
TARGET = -target x86_64-linux-gnu.2.27
FLAGS = -std=c++14 -O2 -Wall -Wextra -Iupstream/src -Iupstream/abi/include
CORE = upstream/src/decoder_msdk.cpp upstream/src/nal_reader.cpp upstream/src/log.cpp upstream/src/yuv_atlas.cpp
RTP = upstream/src/rtp_h264.cpp
FAKE = upstream/test/fake_msdk.cpp
HEADERS = $(wildcard upstream/src/*.h upstream/abi/include/mfx/*.h upstream/test/*.h) stream.h
STUBS = $(addprefix $(OUT)/,libmfxhw64.so libva.so.1 libva-drm.so.1 libias-media_transport-avb_ufipc_bridge.so.1)
BIN = $(OUT)/turn-view-assist-decoder

.PHONY: test target
test: $(OUT)/decoder_test $(OUT)/stream_test $(OUT)/host-decoder
	$(OUT)/decoder_test
	$(OUT)/stream_test
	node test/bridge.js
	TEST_DELAYED=1 node test/bridge.js
	TEST_DELAYED=1 TEST_NO_TIMESTAMP=1 node test/bridge.js

$(OUT)/host-decoder: main.cpp upstream/src/avb_source.cpp test/fake_avb.cpp $(FAKE) $(CORE) $(RTP) $(HEADERS) | $(OUT)
	$(CXX) $(FLAGS) $(filter %.cpp,$^) -pthread -o $@

$(OUT):
	mkdir -p $@

$(OUT)/decoder_test: upstream/test/decoder_test.cpp $(FAKE) $(CORE) $(HEADERS) | $(OUT)
	$(CXX) $(FLAGS) $(filter %.cpp,$^) -pthread -o $@

$(OUT)/stream_test: test/stream_test.cpp $(FAKE) $(CORE) $(RTP) $(HEADERS) | $(OUT)
	$(CXX) $(FLAGS) -I. -Iupstream/test $(filter %.cpp,$^) -pthread -o $@

# Only C exports from the head unit's inventories. These are link inputs,
# never runtime libraries. No binaries from the vehicle are redistributed.
$(OUT)/libmfxhw64.so: upstream/abi/libmfx.symbols
$(OUT)/libva.so.1: upstream/abi/libva.symbols
$(OUT)/libva-drm.so.1: upstream/abi/libva-drm.symbols
$(OUT)/libias-media_transport-avb_ufipc_bridge.so.1: upstream/abi/libias_avb.symbols
$(STUBS): Makefile | $(OUT)
	awk '$$2=="FUNC" && $$1 ~ /^(MFX|va|ias_avbbridge_)/ {print "void " $$1 "(void) {}"}' $(filter %.symbols,$^) > $@.c
	$(ZIG) cc $(TARGET) -shared -Wl,-soname,$(@F) $@.c -o $@

$(BIN): main.cpp upstream/src/avb_source.cpp $(CORE) $(RTP) $(HEADERS) $(STUBS) Makefile | $(OUT)
	$(ZIG) c++ $(TARGET) $(FLAGS) -s -pthread $(filter %.cpp,$^) $(STUBS) -o $@

target: $(BIN)
	python3 verify.py $(BIN)

.PHONY: package
package: target
	install -m 0755 $(BIN) ../tools/turn-view-assist-service/turn-view-assist-decoder
