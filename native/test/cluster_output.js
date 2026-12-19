// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const { execFileSync } = require('child_process');

// Keep the UNIX socket path short even on hosts with a long TMPDIR.
const dir = fs.mkdtempSync('../dist/native/renderer-');
try {
    execFileSync('../dist/native/cluster_output_test', [dir + '/render.sock'], {
        timeout: 15000, stdio: 'inherit',
    });
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
