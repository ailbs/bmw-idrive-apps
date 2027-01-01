'use strict';
const { MAX_AGE_MS, mode, grantFor, isParkingView } = require('./camera-state');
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
        this.icam = icam;
        this.deadline = now + STAGE_MS;
        if (isParkingView(samples.primary)) {
            if (!icam.refresh || now - samples.at < MAX_AGE_MS) return this.block('parking');
            // No video socket, secondary reader or heartbeat during this one read.
            this.phase = 'verifying';
            this.timer = setTimeout(() => this.onReadError(refresh), STAGE_MS);
        }
        if (icam.refresh) {
            this.waiting = true;
            this.nextRead = now + POLL_MS;
            icam.refresh({ fresh: true });
        }
    }
    onReadError(refresh) {
        if (this.phase === 'verifying') {
            this.block('parking');
            refresh();
        } else if ((this.phase === 'showing' || this.phase === 'holding') && !this.readRetried) {
            // Retry once on the next heartbeat, without extending the grant.
            this.readRetried = true;
            this.nextRead = 0;
        }
    }
    received(value, now) {
        this.waiting = false;
        this.readRetried = false;
        if (this.phase !== 'verifying') return;
        clearTimeout(this.timer);
        if (now >= this.deadline || mode(value) !== 'idle') return this.block('parking');
        this.phase = 'checking';
        this.deadline = now + STAGE_MS;
    }
    poll(now) {
        if (this.icam.refresh && now >= this.nextRead) {
            this.nextRead = now + POLL_MS;
            this.icam.refresh();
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
    arm() {
        this.capturing = true;
        return this.link.prepare(this.side);
    }
    withdraw() {
        clearTimeout(this.timer);
        if (this.capturing) {
            this.link.send('0');
            this.capturing = false;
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
        const checking = this.phase === 'checking' || this.phase === 'connecting';
        if (checking && now >= this.deadline) {
            const stage = this.phase === 'checking' ? 'Camera check' : 'Video startup';
            this.log.warn(stage + ' timeout ' + this.side);
            return this.block();
        }

        const ready = this.link.status !== 'offline' && this.link.status !== 'waiting';
        if (!ready && (this.phase === 'preparing' || this.phase === 'requesting')) {
            this.log.warn('Video preparation interrupted ' + this.side + ' service=' + this.link.status);
            return this.block();
        }
        if (this.phase === 'resuming' && (sample.disconnected || !ready || now >= this.deadline)) return this.block();
        if (sample.disconnected || (!ready && this.output !== '0')) {
            // A reconnect cannot renew the original display or check deadline.
            if (!checking) {
                this.phase = 'checking';
                this.deadline = now + STAGE_MS;
            }
            this.withdraw();
            camera.maintain(this, false, now);
            return;
        }
        if (checking || this.phase === 'preparing') return this.prepare(camera, sample, ready, now);
        // A retry is part of the original grant. Conflicting views, lost
        // ownership or an unexpected application terminate that grant.
        if (!camera.owns(this)) return this.block();
        const grant = grantFor(sample, camera.accepted);
        if (this.phase === 'requesting') return this.confirm(camera, sample, grant, target, now);
        // A late secondary poll must hide the picture immediately. Keep only
        // the confirmed ICAM client for one poll, never request a view again.
        if (grant === 'awaitingSecondary') {
            if (this.phase === 'resuming') return;
            if (this.phase === 'holding') return this.block();
            this.withdraw();
            this.phase = 'resuming';
            this.deadline = now + POLL_MS;
            return;
        }
        if (grant !== 'confirmed') return this.block();
        if (this.phase === 'resuming') {
            // Withdrawal invalidated the old capture, including its frame IDs.
            if (!this.arm()) return;
            this.phase = 'showing';
        }
        this.show(target, now, this.size);
    }
    confirm(camera, sample, grant, target, now) {
        if (grant === 'busy' || grant === 'unknown') return this.block();
        if (now >= this.deadline) {
            this.log.warn('Camera confirmation timeout ' + this.side + ' after ' + STAGE_MS + ' ms');
            return this.block();
        }
        const canRetry = sample.idleChecked;
        const accepted = camera.accepted;
        const fresh = accepted && sample.sampledAt > accepted.at;
        if (!camera.maintain(this, true, now, canRetry, fresh)) return;
        if (grant === 'confirmed') {
            this.log.info('Video display authorized ' + this.side + ' elapsed_ms=' + (now - this.started));
            this.phase = 'showing';
            this.show(target, now, this.size);
        } else if (this.icam.refresh && this.readFor !== accepted) {
            // A notification may precede changeState's return. Read once on
            // acceptance instead of waiting for the next one-second poll.
            this.readFor = accepted;
            this.nextRead = now + POLL_MS;
            this.icam.refresh({ fresh: true });
        } else if (canRetry && !camera.retried && fresh && now - accepted.at >= POLL_MS) {
            camera.select(this, true);
        }
    }
    prepare(camera, sample, ready, now) {
        const idle = mode(sample.state) === 'idle';
        if (this.phase === 'preparing') {
            if (now >= this.deadline) {
                this.log.warn('Video preparation timeout ' + this.side + ' after ' + STAGE_MS + ' ms');
                return this.block();
            }
            if (!idle) return this.block();
        }
        // Camera ownership is granted by the active turn and can be acquired
        // while the already-warm video service finishes its handshake.
        // Publishing still waits for both service readiness and camera state.
        const attached = camera.maintain(this, idle, now);
        if (this.waiting || !sample.checked) return;
        // A socket reconnect or a previous client's release can first retry
        // at the check deadline. Allow one more stage after a timely sample,
        // without authorizing a view or extending a display deadline.
        if (this.phase === 'checking' && ((!ready && sample.idleChecked) ||
            (camera.retiring && (sample.idleChecked || sample.activeAt !== null)))) {
            this.phase = 'connecting';
            this.deadline += STAGE_MS;
        }
        if (!attached || !ready || !sample.idleChecked) return;
        if (this.phase !== 'preparing') {
            this.phase = 'preparing';
            this.started = now;
            this.deadline = now + STAGE_MS;
            this.log.info('Video preparation started ' + this.side);
        }
        if (!this.arm()) return;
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
