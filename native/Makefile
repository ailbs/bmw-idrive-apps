# SPDX-License-Identifier: GPL-3.0-or-later
OUT = ../dist/native
ZIG ?= zig
TARGET = -target x86_64-linux-gnu.2.27
FLAGS = -std=c++14 -O2 -Wall -Wextra -Iupstream/src -Iupstream/abi/include
CR = upstream/cluster-render
CLIENT = $(CR)/client/client.cpp $(CR)/client/protocol.cpp $(wildcard $(CR)/include/cluster_render/*.h)
CLUSTER = display_command.h cluster_session.h cluster_output.cpp cluster_output.h cluster_pixels.h $(OUT)/video_profile.h $(CLIENT)
DISPLAY_FLAGS = -I$(CR)/include -I. -I$(OUT) -ffp-contract=off
CENTRE = display_command.h centre_output.h centre_pixels.h centre_ring.h $(OUT)/video_profile.h
CORE = upstream/src/decoder_msdk.cpp upstream/src/nal_reader.cpp upstream/src/log.cpp upstream/src/yuv_atlas.cpp
RTP = upstream/src/rtp_h264.cpp
FAKE = upstream/test/fake_msdk.cpp
FUSION = upstream/src/decoder_msdk.h mosaic_frames.h mosaic_tag.h side_rear_map.h side_rear_alignment.h side_rear_vertical.h side_rear_registration.h side_rear_seam.h side_rear.h $(OUT)/video_profile.h
HEADERS = $(FUSION) display_control.h receiver.h $(wildcard upstream/src/*.h upstream/abi/include/mfx/*.h upstream/test/*.h) stream.h
STUBS = $(addprefix $(OUT)/,libmfxhw64.so libva.so.1 libva-drm.so.1 libias-media_transport-avb_ufipc_bridge.so.1)
BIN = $(OUT)/turn-view-assist-decoder

.PHONY: test target test-target
test: $(OUT)/mosaic_tag_test $(OUT)/fusion_test $(OUT)/decoder_test $(OUT)/stream_test $(OUT)/host-decoder $(OUT)/control_test \
      $(OUT)/centre_pixels_test $(OUT)/centre_output_test $(OUT)/cluster_pixels_test \
      $(OUT)/cluster_output_test $(OUT)/cluster_shm_test
	$(OUT)/mosaic_tag_test
	$(OUT)/fusion_test
	$(OUT)/decoder_test
	$(OUT)/stream_test
	$(OUT)/centre_output_test
	$(OUT)/control_test
	node test/centre_pixels.js
	node test/cluster_pixels.js
	node test/edges.js
	node test/cluster_output.js
	$(OUT)/cluster_shm_test
	node test/bridge.js
	node test/fusion.js
	node test/withdraw.js
	TEST_DELAYED=1 node test/bridge.js
	TEST_DELAYED=1 TEST_NO_TIMESTAMP=1 node test/bridge.js

$(OUT)/video_profile.h: generate_video_profile.js ../tools/turn-view-assist-service/warning.js ../tools/turn-view-assist-service/frames.js | $(OUT)
	node $< > $@.tmp && mv $@.tmp $@

$(OUT)/centre_pixels_test: test/centre_pixels_test.cpp $(CENTRE) Makefile | $(OUT)
	$(CXX) $(FLAGS) $(DISPLAY_FLAGS) $< -o $@

$(OUT)/centre_output_test: test/centre_output_test.cpp $(CENTRE) Makefile | $(OUT)
	$(CXX) $(FLAGS) $(DISPLAY_FLAGS) -DTVA_HOST_TEST $< -o $@

$(OUT)/cluster_pixels_test: test/cluster_pixels_test.cpp cluster_pixels.h $(OUT)/video_profile.h Makefile | $(OUT)
	$(CXX) $(FLAGS) $(DISPLAY_FLAGS) $< -o $@

$(OUT)/control_test: test/control.cpp display_control.h display_command.h $(OUT)/video_profile.h Makefile | $(OUT)
	$(CXX) $(FLAGS) $(DISPLAY_FLAGS) $< -o $@

$(OUT)/cluster_shm_test: test/cluster_shm.cpp test/slot_file.h test/cluster_receiver.h $(CLIENT) Makefile | $(OUT)
	$(CXX) $(FLAGS) $(DISPLAY_FLAGS) -DTVA_TEST_SHM $(filter %.cpp,$^) -pthread -o $@

$(OUT)/cluster_output_test: test/cluster_output.cpp test/cluster_receiver.h test/slot_file.h $(CLUSTER) Makefile | $(OUT)
	$(CXX) $(FLAGS) $(DISPLAY_FLAGS) -DTVA_TEST_SHM $(filter %.cpp,$^) -pthread -o $@

$(OUT)/host-decoder: $(CLUSTER) $(CENTRE) Makefile main.cpp receiver.cpp upstream/src/avb_source.cpp test/fake_avb.cpp test/mosaic_fixture.h $(FAKE) $(CORE) $(RTP) $(HEADERS) | $(OUT)
	$(CXX) $(FLAGS) $(DISPLAY_FLAGS) -DTVA_HOST_TEST $(filter %.cpp,$^) -pthread -o $@

$(OUT):
	mkdir -p $@

$(OUT)/decoder_test: upstream/test/decoder_test.cpp $(FAKE) $(CORE) $(HEADERS) | $(OUT)
	$(CXX) $(FLAGS) $(filter %.cpp,$^) -pthread -o $@

$(OUT)/mosaic_tag_test: test/mosaic_tag.cpp test/mosaic_fixture.h mosaic_tag.h Makefile | $(OUT)
	$(CXX) $(FLAGS) -I. $< -o $@

$(OUT)/fusion_test: test/fusion.cpp test/mosaic_fixture.h $(FUSION) Makefile | $(OUT)
	$(CXX) $(FLAGS) $(DISPLAY_FLAGS) $< -o $@

.PHONY: fusion-bench
fusion-bench: $(OUT)/fusion_test
	$(OUT)/fusion_test bench

$(OUT)/stream_test: test/stream_test.cpp $(OUT)/video_profile.h $(FAKE) $(CORE) $(RTP) $(HEADERS) | $(OUT)
	$(CXX) $(FLAGS) -I. -I$(OUT) -Iupstream/test $(filter %.cpp,$^) -pthread -o $@

# Only C exports from the head unit's inventories. These are link inputs,
# never runtime libraries. No binaries from the vehicle are redistributed.
$(OUT)/libmfxhw64.so: upstream/abi/libmfx.symbols
$(OUT)/libva.so.1: upstream/abi/libva.symbols
$(OUT)/libva-drm.so.1: upstream/abi/libva-drm.symbols
$(OUT)/libias-media_transport-avb_ufipc_bridge.so.1: upstream/abi/libias_avb.symbols
$(STUBS): Makefile | $(OUT)
	awk '$$2=="FUNC" && $$1 ~ /^(MFX|va|ias_avbbridge_)/ {print "void " $$1 "(void) {}"}' $(filter %.symbols,$^) > $@.c
	$(ZIG) cc $(TARGET) -shared -Wl,-soname,$(@F) $@.c -o $@

$(BIN): $(CLUSTER) $(CENTRE) main.cpp receiver.cpp upstream/src/avb_source.cpp $(CORE) $(RTP) $(HEADERS) $(STUBS) Makefile | $(OUT)
	$(ZIG) c++ $(TARGET) $(FLAGS) $(DISPLAY_FLAGS) -s -pthread -fPIE -pie -Wl,--dynamic-linker=/lib/ld-linux-x86-64.so.2 \
		$(filter %.cpp,$^) $(STUBS) -o $@

target: $(BIN)
	python3 verify.py $(BIN)

test-target: target
	python3 test/verify_pie.py $(BIN)

.PHONY: package
package: target
	install -m 0755 $(BIN) ../tools/turn-view-assist-service/turn-view-assist-decoder

.PHONY: bench
bench: $(OUT)/bench
	node test/bench.js

$(OUT)/bench: test/bench.cpp $(CENTRE) Makefile | $(OUT)
	$(CXX) $(FLAGS) $(DISPLAY_FLAGS) -DTVA_HOST_TEST $< -pthread -o $@

.PHONY: cluster-bench
cluster-bench: $(OUT)/cluster_bench $(OUT)/cluster_pixels_test
	node test/cluster_bench.js

$(OUT)/cluster_bench: test/cluster_bench.cpp test/slot_file.h test/cluster_receiver.h display_command.h cluster_pixels.h $(OUT)/video_profile.h $(CLIENT) Makefile | $(OUT)
	$(CXX) $(FLAGS) $(DISPLAY_FLAGS) -DTVA_TEST_SHM $(filter %.cpp,$^) -pthread -o $@
