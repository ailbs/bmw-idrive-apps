'use strict';
const mgu = require('./kit/mgu');
const { background } = require('./session');
const { draw, tabs, vehiclePane } = require('./view');

mgu.run({
    background,
    start(ctx) {
        let page = 0;
        const render = () => {
            const cv = ctx.canvas(1600, 520);
            draw(cv, ctx.theme(), ctx.background.snapshot(), ctx.settings, page, ctx.spec, sh => ctx.sheet(sh));
            return ctx.ui.image('MAIN_GFX', cv);
        };
        const open = (index) => {
            page = index;
            return Promise.all([ctx.ui.text('BTN_PAGE', tabs[1 - page]), render()]);
        };
        ctx.onSettingsPreview((cv, t) => vehiclePane(cv, t, ctx.background.snapshot(), ctx.settings));
        ctx.onTab(open);
        ctx.ui.onClick('BTN_PAGE', () => open(1 - page));
        ctx.loop('MAIN', 4, render);
        return render();
    },
});
