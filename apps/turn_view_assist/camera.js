'use strict';
const { MOSAIC_REQUEST } = require('./camera-state');

// One ICAM client per active Turn. The video service may stay warm while idle,
// but camera ownership remains demand-driven. Video readiness never changes it.
class Camera {
    constructor(call, log, samples) {
        this.samples = samples;
        this.call = call;
        this.log = log;
        this.cookie = null;
        this.owner = null;
        this.pending = null;
        this.queued = null;
        this.retiring = false;
        this.retryReleaseAt = null;
    }
    get attached() {
        return this.cookie !== null;
    }
    get requestedSide() {
        return this.owner && this.owner.side;
    }
    owns(turn) {
        return this.owner === turn && !this.retiring;
    }
    failed(turn) {
        return this.failure === turn;
    }
    // Without an active turn there is no camera client. Wake the session on
    // completion or at the existing release deadline, never by polling.
    standby(now, refresh) {
        this.maintain(null, false, now);
        this.onStandbyChange = refresh;
        if (!this.pending && this.retryReleaseAt !== null) {
            this.retryTimer = setTimeout(refresh, this.retryReleaseAt - Date.now());
        }
    }
    cancelStandby() {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
        this.onStandbyChange = null;
    }
    settled(notify) {
        this.queued = this.pending = null;
        if (notify) {
            const wake = this.onChange || this.onStandbyChange;
            if (wake) wake();
        }
    }
    // Reconcile the client before issuing any perspective change. A queued
    // acquisition loses permission permanently when its original turn ends.
    maintain(turn, allowed, now, canSelect = false, fresh = false) {
        this.cancelStandby();
        if (this.owner && (!allowed || this.owner !== turn)) this.retiring = true;
        const queued = this.queued;
        if (queued && (!allowed || queued.turn !== turn || this.retiring ||
            (queued.method === 'changeState' && (!canSelect || (queued.retry && !fresh))))) {
            this.queued = null;
        }
        if (this.pending || (this.retryReleaseAt !== null && now < this.retryReleaseAt)) return false;
        if (this.cookie !== null && (!allowed || this.retiring)) {
            this.detach();
            return false;
        }
        if (!allowed || this.failed(turn)) return false;
        if (this.cookie !== null) return true;
        this.issue(turn, 'clientAttach', { type: 'CLIENT_INDIRECT' }, result => {
            const cookie = typeof result === 'object' ? result.cookie : result;
            if (!Number.isInteger(cookie)) throw new Error('Invalid camera cookie');
            this.cookie = cookie;
        });
        return false;
    }
    select(turn, retry) {
        this.owner = turn;
        this.retried = retry;
        if (!retry) this.accepted = null;
        this.issue(turn, 'changeState', { cookie: this.cookie, desiredState: MOSAIC_REQUEST }, () => {
            this.accepted = { at: Date.now(), sequence: this.samples.sequence };
            this.log.info('Camera ' + turn.side + ' changeState returned, attempt=' + (retry ? 2 : 1) +
                ' perspective=' + MOSAIC_REQUEST.perspective);
        }, retry);
    }
    issue(turn, method, args, accept, retry = false) {
        this.failure = undefined;
        const operation = this.queued = { turn, method, retry };
        let skipped = false;
        const valid = () => {
            skipped = this.queued !== operation;
            this.queued = null;
            return !skipped;
        };
        this.pending = this.call(method, args, valid).then(result => {
            if (!skipped) accept(result);
            // A matching confirmation can cancel a queued retry while the
            // original request remains valid. A skipped first call has no grant.
            else if (method === 'changeState' && !retry) this.retiring = true;
        }).catch(err => {
            this.log.warn(method + ': ' + err.message);
            this.failure = turn;
        }).then(() => this.settled(this.attached || this.failed(null)));
    }
    detach(final = false) {
        this.retiring = true;
        this.pending = this.call('clientDetach', { cookie: this.cookie }).then(() => {
            this.cookie = this.owner = this.retryReleaseAt = null;
            this.retiring = false;
        }, err => {
            const message = final ? 'Final clientDetach failed on shutdown, camera release unconfirmed' : 'clientDetach';
            this.log.warn(message + ': ' + err.message);
            this.retryReleaseAt = Date.now() + 3000;
        }).then(() => this.settled(true));
    }
    async shutdown() {
        this.cancelStandby();
        this.queued = null;
        await this.pending;
        // A late attach still owns a cookie. Release it even during retry backoff.
        if (this.cookie !== null) {
            this.detach(true);
            await this.pending;
        }
    }
}
module.exports = { Camera };
