'use strict';
const { VIEW, MAX_AGE_MS, mode, isParkingView } = require('./camera-state');
const { displayCommand } = require('./link');

const STAGE_MS = 3000;
const POLL_MS = 1000;

// A single signal owns its decisions, deadlines and display command. Blocked
// turns stay blocked until release or a direction change, never across turns.
class Turn {
    constructor(side, link, log, size) {
        this.side = side;
        this.link = link;
        this.log = log;
        this.phase = 'checking';
        this.output = '0';
        this.video = null;
        this.size = size;
        this.target = null;
    }
    get running() {
        return this.phase !== 'blocked' && this.phase !== 'verifying';
    }
    get visible() {
        return this.output !== '0' && this.link.status === 'visible';
    }
    // Settings may change the selected side without ending the physical
    // signal. Only a refusal specific to the cluster permits a new target.
    skipped(signal, target) {
        return this.phase === 'blocked' && this.side === signal &&
            (this.reason !== 'cluster' || target === 'cluster');
    }
    start(samples, icam, now, refresh) {
        if (isParkingView(samples.primary)) {
            if (!icam.refresh || now - samples.at < MAX_AGE_MS) return this.block('parking');
            // No video socket, secondary reader or heartbeat during this one read.
            this.phase = 'verifying';
            this.deadline = now + STAGE_MS;
            this.timer = setTimeout(() => this.onReadError(refresh), STAGE_MS);
        }
        if (icam.refresh) {
            this.waiting = true;
            this.nextRead = now + POLL_MS;
            icam.refresh({ fresh: true });
        }
    }
    onReadError(refresh) {
        // Only a failed parking check ends the turn. A missed periodic
        // reading does not invalidate an already confirmed view.
        if (this.phase !== 'verifying') return;
        this.block('parking');
        refresh();
    }
    received(value, now) {
        this.waiting = false;
        if (this.phase !== 'verifying') return;
        clearTimeout(this.timer);
        if (now >= this.deadline || mode(value) !== 'idle') return this.block('parking');
        this.phase = 'checking';
    }
    poll(icam, now) {
        if (icam.refresh && now >= this.nextRead) {
            this.nextRead = now + POLL_MS;
            icam.refresh();
        }
        this.link.tick(true, now);
    }
    hold(seconds, finish) {
        if (!seconds || !this.visible) return false;
        this.phase = 'holding';
        this.timer = setTimeout(finish, seconds * 1000);
        return true;
    }
    resume() {
        clearTimeout(this.timer);
        this.phase = 'showing';
    }
    setDisplay(target, size) {
        const displayChanged = this.target === null || (target === 'cluster') !== (this.target === 'cluster');
        if (displayChanged) this.size = size;
        this.target = target;
    }
    withdraw() {
        clearTimeout(this.timer);
        if (this.phase === 'preparing' || this.phase === 'requesting' || this.output !== '0') {
            this.link.send('0');
            this.output = '0';
        }
    }
    block(reason = 'camera') {
        this.withdraw();
        this.phase = 'blocked';
        this.reason = reason;
    }
    checkVideo(target, now) {
        if (!this.video || this.video.target !== target) {
            this.video = null;
            return;
        }
        const status = this.link.status;
        if (target === 'cluster' && status === 'clusterUnavailable') return this.block('cluster');
        if (status === 'clusterFull') this.video.deadline = now + STAGE_MS;
        else if (this.video.deadline !== null && now >= this.video.deadline) {
            this.log.warn('No video confirmation within ' + STAGE_MS + ' ms: ' + this.side + ' ' + target + ' service=' + status);
            this.block();
        } else if (status === 'visible') this.video.deadline = null;
        else if (this.video.deadline === null) this.video.deadline = now + STAGE_MS;
    }
    update(camera, sample, target, now) {
        if (!this.running) return;
        this.checkVideo(target, now);
        if (this.phase === 'blocked') return;
        if (sample.parking) return this.block('parking');
        if (camera.failed(this)) return this.block();

        const ready = this.link.status !== 'offline' && this.link.status !== 'waiting';
        if (!ready && (this.phase === 'preparing' || this.phase === 'requesting')) {
            this.log.warn('Video preparation interrupted ' + this.side + ' service=' + this.link.status);
            return this.block();
        }
        if (sample.disconnected || (!ready && this.output !== '0')) {
            // A reconnect may recover the same view but cannot renew its deadline.
            this.withdraw();
            this.phase = 'checking';
            camera.maintain(this, false, now);
            return;
        }
        const status = mode(sample.state);
        const idle = status === 'idle';
        if (this.phase === 'checking' || this.phase === 'preparing') {
            return this.prepare(camera, idle, ready, !this.waiting && sample.checked, now);
        }
        // A retry is part of the original grant. Conflicting views, lost
        // ownership or an unexpected application terminate that grant.
        if (!camera.owns(this)) return this.block();
        const match = status === 'active' && sample.state.perspective === VIEW[this.side];
        if (this.phase === 'requesting') {
            if (!idle && !match) return this.block();
            return this.confirm(camera, sample, match, target, now, this.size);
        }
        if (!match) return this.block();
        this.show(target, now, this.size);
    }
    confirm(camera, sample, match, target, now, size) {
        if (!match && now >= this.deadline) {
            this.log.warn('Camera confirmation timeout ' + this.side + ' after ' + STAGE_MS + ' ms');
            return this.block();
        }
        const fresh = camera.acceptedAt !== null && sample.sampledAt > camera.acceptedAt &&
            now - sample.sampledAt < MAX_AGE_MS;
        if (!camera.maintain(this, true, now, !match && sample.checked, fresh)) return;
        if (match) {
            this.log.info('Video display authorized ' + this.side + ' elapsed_ms=' + (now - this.started));
            this.phase = 'showing';
            this.show(target, now, size);
        } else if (!camera.retried && sample.checked && fresh && now - camera.acceptedAt >= POLL_MS) {
            camera.select(this, true);
        }
    }
    prepare(camera, idle, ready, checked, now) {
        if (this.phase === 'preparing') {
            if (now >= this.deadline) {
                this.log.warn('Video preparation timeout ' + this.side + ' after ' + STAGE_MS + ' ms');
                return this.block();
            }
            if (!idle) return this.block();
            if (!checked) {
                this.withdraw();
                this.phase = 'checking';
            }
        }
        // Attach the camera only for this active turn. The bridge may already
        // be warm, but camera ownership never crosses an idle boundary.
        // Camera ownership is granted by the active turn and can be acquired
        // while the already-warm video service finishes its handshake.
        // Publishing still waits for both service readiness and camera state.
        if (!camera.maintain(this, idle, now) || !ready || !checked) return;
        if (this.phase === 'checking') {
            this.phase = 'preparing';
            this.started = now;
            this.deadline = now + STAGE_MS;
            this.log.info('Video preparation started ' + this.side);
        }
        if (!this.link.prepare(this.side)) return;
        this.log.info('Video receiver ready ' + this.side + ' elapsed_ms=' + (now - this.started));
        this.phase = 'requesting';
        this.deadline = now + STAGE_MS;
        camera.select(this, false);
    }
    show(target, now, size) {
        const command = displayCommand(this.side, target, size);
        if (command === this.output) return;
        this.output = command;
        this.link.send(command);
        if (!this.video) this.video = { target, deadline: now + STAGE_MS };
    }
}
module.exports = { Turn };
