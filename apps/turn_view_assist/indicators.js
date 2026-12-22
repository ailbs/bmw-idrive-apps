'use strict';

// Light.StatusFunctionsIndicators carries two different enums. Numeric keys
// also match their string representation. Lock and alarm flashes have no side.
const ACTIVE = {
    __proto__: null,
    7: 'left', 9: 'left', 18: 'left', 20: 'left', 22: 'left',
    8: 'right', 10: 'right', 19: 'right', 21: 'right', 23: 'right',
    1: 'both', 6: 'both', 12: 'both', 13: 'both', 16: 'both', 24: 'both', 25: 'both',
    DAUERBLINKEN_LINKS: 'left', TIPPBLINKEN_LINKS: 'left', DAUERBLINKEN_RECHTS: 'right', TIPPBLINKEN_RECHTS: 'right',
    WARNBLINKEN_MANUELL: 'both', CRASH_BLINKEN: 'both', AUFFAHRWARNBLINKEN: 'both', WARNBLINKEN_NACH_GEFAHRENBREMSUNG: 'both',
    FAS_WARNBLINKEN_AUSPRAEGUNG_1: 'both', FAS_WARNBLINKEN_AUSPRAEGUNG_2: 'both', FAS_WARNBLINKEN_AUSPRAEGUNG_3: 'both',
    FAS_RICHTUNGSBLINKEN_LOWPRIO_LINKS: 'left', FAS_RICHTUNGSBLINKEN_MIDPRIO_LINKS: 'left', FAS_RICHTUNGSBLINKEN_HIGHPRIO_LINKS: 'left',
    FAS_RICHTUNGSBLINKEN_LOWPRIO_RECHTS: 'right', FAS_RICHTUNGSBLINKEN_MIDPRIO_RECHTS: 'right', FAS_RICHTUNGSBLINKEN_HIGHPRIO_RECHTS: 'right',
};
const CONTROL = {
    __proto__: null,
    1: 'left', 3: 'left', 2: 'right', 4: 'right', 8: 'both',
    TIPP_BLINKEN_LINKS_EIN: 'left', DAUER_BLINKEN_LINKS_EIN: 'left',
    TIPP_BLINKEN_RECHTS_EIN: 'right', DAUER_BLINKEN_RECHTS_EIN: 'right',
    BEIDSEITIGES_BLINKEN_EIN: 'both',
};

function enumKey(field) {
    if (field == null) return null;
    const key = typeof field === 'object' ? field.name || field.value : field;
    return typeof key === 'number' || typeof key === 'string' ? key : '?';
}

function fields(value) {
    if (value && typeof value === 'object') {
        return { active: enumKey(value.activeFunctionIndicateDirection), control: enumKey(value.controlIndicateDirection) };
    }
    return { active: enumKey(value), control: null };
}

function turnOf(value) {
    const { active, control } = fields(value);
    const command = CONTROL[control];
    // Either hazard wins. A present active function, including off or a
    // non-turn flash, takes precedence over a stale stalk direction.
    if (command === 'both' || active === null) return command || null;
    return ACTIVE[active] || null;
}

function describeIndicators(value) {
    const { active, control } = fields(value);
    return 'active=' + (active === null ? '-' : active) + ' control=' + (control === null ? '-' : control);
}

module.exports = { turnOf, describeIndicators };
