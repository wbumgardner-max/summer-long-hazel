import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const app = read('app.js');
const modes = ['off', 'archived', 'live', 'archive', 'LIVE', 'live ', '', null, false, 1];

test('only known active modes load tournament scripts on either page', () => {
    for (const page of ['index.html', 'admin/index.html']) {
        const bootstrap = read(page).match(/<script>(loadSiteScripts\(.*?\);)<\/script>/)[1];
        for (const mode of modes) {
            const writes = [];
            const document = {
                currentScript: {src: 'https://example.org/site-mode.js'},
                readyState: 'loading', head: {appendChild() {}},
                documentElement: {classList: {add() {}}},
                addEventListener() {}, createElement: () => ({}),
                write: html => writes.push(html)
            };
            const source = read('site-mode.js').replace(/var SITE_MODE = [^;]+;/, 'var SITE_MODE = ' + JSON.stringify(mode) + ';');
            vm.runInNewContext(source + '\n' + bootstrap, {document, URL});
            assert.equal(writes.length, ['live', 'archived'].includes(mode) ? 3 : 0, page + ' mode ' + mode);
        }
    }
});

test('stale scripts cannot contact the shared sheet outside live mode', async () => {
    for (const mode of [...modes, undefined]) {
        const requests = [];
        const page = {
            SITE_MODE: mode, document: {addEventListener() {}}, setTimeout: fn => fn(),
            fetch: async (_url, opts) => {
                requests.push(opts.method || 'GET');
                return {ok: true, json: async () => ({matches: []})};
            },
            TOURNAMENT_DATA: {}, saveData() {}
        };
        vm.runInNewContext(app, page);
        page.refreshTournamentViews = () => {};
        await page.syncSharedScores();
        const write = page.writeSharedScore({});
        if (mode === 'live') await write;
        else await assert.rejects(write, /live/i);
        assert.deepEqual(requests, mode === 'live' ? ['GET', 'POST', 'GET'] : []);
    }
});

test('admin edits accept exactly the 41 legal splits on the half-point grid', async () => {
    const page = {SITE_MODE: 'live', document: {addEventListener() {}}, getTeamName: String};
    vm.runInNewContext(app, page);
    let writes = 0, saves = 0;
    page.writeSharedScore = async () => { writes++; };
    page.saveData = () => { saves++; };
    page.refreshTournamentViews = page.showToast = () => {};
    async function edit(a, b, valid) {
        const before = {id: 1, team1Id: 3, team2Id: 4, team1Points: 12, team2Points: 8, winner: 3};
        const match = {...before};
        page.TOURNAMENT_DATA = {matches: [match]};
        const answers = [String(a), String(b)];
        page.prompt = () => answers.shift();
        writes = saves = 0;
        await page.editMatchScore(1);
        assert.equal(saves, Number(valid), a + ' / ' + b);
        assert.equal(writes, Number(valid));
        if (!valid) assert.deepEqual(match, before);
        else assert.deepEqual([match.team1Points, match.team2Points, match.winner],
                              [a, b, a === b ? null : a > b ? 3 : 4]);
    }
    for (let i = -2; i <= 42; i++) {
        for (let j = -2; j <= 42; j++) {
            await edit(i/2, j/2, i >= 0 && j >= 0 && i + j === 40);
        }
    }
    for (const pair of [['4x', 16], [' ', 20], [0.25, 19.75], ['0xA', 10], ['2e1', 0]]) {
        await edit(...pair, false);
    }
});

test('player preview and submission agree on the score grid and reject self-play', async () => {
    const nodes = {};
    const get = id => nodes[id] ??= {
        value: '', options: [], style: {}, classList: {add() {}, remove() {}}
    };
    const page = {
        SITE_MODE: 'live',
        document: {getElementById: get, addEventListener() {}},
        TOURNAMENT_DATA: {matches: []}
    };
    vm.runInNewContext(app, page);
    page.saveData = page.showToast = page.refreshTournamentViews = () => {};
    const posted = [];
    page.writeSharedScore = async match => posted.push(match);
    get('team1').value = '3';
    get('team2').value = '4';
    get('match-date').value = '2026-08-20';
    const event = {preventDefault() {}, target: {reset() {}}};
    for (let i = -2; i <= 42; i++) {
        for (const raw of [String(i / 2), '', String(i / 2) + 'x', String(i / 2 + .25)]) {
            get('team1-points-input').value = raw;
            get('team2-points-input').value = String(20 - i / 2);
            const valid = raw === String(i / 2) && i >= 0 && i <= 40;
            page.validateAndPreviewResult();
            assert.equal(get('submit-btn').disabled, !valid);
            const n = posted.length;
            await page.handleScoreSubmit(event);
            assert.equal(posted.length - n, Number(valid));
        }
    }
    get('team2').value = '3';
    get('team1-points-input').value = '10';
    get('team2-points-input').value = '10';
    await page.handleScoreSubmit(event);
    assert.equal(posted.length, 41);
    assert.equal(page.TOURNAMENT_DATA.matches.length, 1);
});
