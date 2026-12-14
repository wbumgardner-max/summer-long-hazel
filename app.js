// Summer Long Hazel - Main Application

const SCORE_API_URL = 'https://script.google.com/macros/s/AKfycby6Dm2HEUtXcdNXUPY2sflBO_VFxhtpdHhi-iYmgGAmds5FDboqLRu-5xiZ1ts89Nde4w/exec';
let scoreSubmitInProgress = false;
let leaderboardLastUpdatedAt = null;

const FLIGHT_LABELS = {
    titleist: 'Titleist',
    ping: 'Ping',
    taylormade: 'TaylorMade',
    callaway: 'Callaway',
    pxg: 'PXG'
};

const COURSE_LABEL = 'CGC';

document.addEventListener('DOMContentLoaded', () => {
    // Fail closed if this script ever loads without the site switch (e.g. a stale cached page).
    if (typeof SITE_MODE === 'undefined' || (SITE_MODE !== 'live' && SITE_MODE !== 'archived')) return;
    initNavigation();
    initLeaderboard();
    initPayment();
    initScoreForm();
    initSchedule();
    initAdmin();
    if (SITE_MODE === 'archived') {
        initArchivedMode();
        return;
    }
    syncSharedScores();
    setInterval(syncSharedScores, 60000); // keep open leaderboards reasonably fresh
    
    // Secret admin access via /admin path or session flag
    const isAdminMode = window.location.pathname.includes('admin') || 
                        sessionStorage.getItem('slh-admin') === 'true' ||
                        window.location.hash === '#admin-redirect';
    
    if (isAdminMode) {
        // Clear the flag so refresh goes back to normal (unless on /admin path)
        if (window.location.hash === '#admin-redirect') {
            sessionStorage.removeItem('slh-admin');
            history.replaceState(null, '', window.location.pathname);
        }
        
        const adminBtn = document.getElementById('admin-nav-btn');
        if (adminBtn) {
            adminBtn.style.display = 'inline-flex';
            adminBtn.click(); // Auto-show admin view
        }
    }
});

// ==================== Archived Mode ====================
// Read-only season results. Set SITE_MODE to 'live' in site-mode.js to restore everything.
function initArchivedMode() {
    document.querySelectorAll('[data-view="submit"], [data-view="payment"], [data-view="admin"]').forEach(button => button.remove());
    document.querySelectorAll('#submit, #payment, #admin').forEach(section => section.remove());
    if (!document.querySelector('.view.active')) document.querySelector('.nav-btn')?.click();

    const notice = document.createElement('p');
    notice.className = 'leaderboard-meta';
    notice.textContent = '2026 season archive · Final results';
    document.querySelector('main').prepend(notice);

    if (typeof ARCHIVED_SCORES !== 'undefined') {
        TOURNAMENT_DATA.matches = normalizeMatches(ARCHIVED_SCORES.matches);
        leaderboardLastUpdatedAt = new Date(ARCHIVED_SCORES.snapshotAt);
    }
    refreshTournamentViews();
}

// ==================== Shared Score Database ====================
async function syncSharedScores(showSuccessToast = false) {
    if (typeof SITE_MODE === 'undefined' || SITE_MODE !== 'live') return;
    try {
        const response = await fetch(`${SCORE_API_URL}?t=${Date.now()}`, { cache: 'no-store' });
        if (!response.ok) throw new Error('Could not load shared scores');
        const data = await response.json();
        if (!Array.isArray(data.matches)) throw new Error('Invalid shared score response');

        TOURNAMENT_DATA.matches = normalizeMatches(data.matches);
        leaderboardLastUpdatedAt = new Date();
        saveData();
        refreshTournamentViews();
        if (showSuccessToast) showToast('Scores synced!', 'success');
    } catch (error) {
        console.warn('Shared score sync failed; using local cached scores.', error);
    }
}

async function writeSharedScore(payload) {
    if (typeof SITE_MODE === 'undefined' || SITE_MODE !== 'live') throw new Error('Scoring is not live');
    // Apps Script writes successfully with a simple no-cors POST. We then refresh
    // from the readable GET endpoint so every browser uses the shared sheet state.
    await fetch(SCORE_API_URL, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
    });

    await new Promise(resolve => setTimeout(resolve, 750));
    await syncSharedScores();
}

function getMatchId(team1Id, team2Id) {
    const lowTeamId = Math.min(team1Id, team2Id);
    const highTeamId = Math.max(team1Id, team2Id);
    return (lowTeamId * 1000) + highTeamId;
}

function getMatchPairKey(match) {
    return getMatchId(Number(match.team1Id), Number(match.team2Id));
}

function getMatchTimestamp(match) {
    return new Date(match.updatedAt || match.submittedAt || match.date || 0).getTime() || 0;
}

function normalizeMatches(matches) {
    const matchesByPair = new Map();

    matches.forEach(match => {
        const key = getMatchPairKey(match);
        const existing = matchesByPair.get(key);

        if (!existing || getMatchTimestamp(match) >= getMatchTimestamp(existing)) {
            matchesByPair.set(key, match);
        }
    });

    return Array.from(matchesByPair.values());
}

function getMatchPointsForTeam(match, teamId) {
    if (Number(match.team1Id) === Number(teamId)) return match.team1Points;
    if (Number(match.team2Id) === Number(teamId)) return match.team2Points;
    return null;
}

function isMatchWinner(match, teamId) {
    return Number(match.winner) === Number(teamId);
}

function renderWinnerBadge(match, teamId) {
    return isMatchWinner(match, teamId) ? '<span class="winner-badge">Winner</span>' : '';
}

function upsertLocalMatch(match) {
    const existingIndex = TOURNAMENT_DATA.matches.findIndex(m =>
        Number(m.id) === Number(match.id) ||
        ((Number(m.team1Id) === Number(match.team1Id) && Number(m.team2Id) === Number(match.team2Id)) ||
         (Number(m.team1Id) === Number(match.team2Id) && Number(m.team2Id) === Number(match.team1Id)))
    );

    if (existingIndex >= 0) {
        TOURNAMENT_DATA.matches[existingIndex] = { ...TOURNAMENT_DATA.matches[existingIndex], ...match };
    } else {
        TOURNAMENT_DATA.matches.push(match);
    }

    TOURNAMENT_DATA.matches = normalizeMatches(TOURNAMENT_DATA.matches);
}

function refreshTournamentViews() {
    calculateStandings();

    const activeFlight = document.querySelector('.flight-tab.active')?.dataset.flight || 'all';
    renderLeaderboard(activeFlight);
    renderSchedule();

    const adminContent = document.getElementById('admin-content');
    if (adminContent && adminContent.style.display !== 'none') {
        renderPendingScores();
    }
}

// ==================== Navigation ====================
function initNavigation() {
    const navBtns = document.querySelectorAll('.nav-btn');
    navBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const viewId = btn.dataset.view;
            showView(viewId);
            navBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
        });
    });
}

function showView(viewId) {
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.getElementById(viewId).classList.add('active');
}

// ==================== Leaderboard ====================
function initLeaderboard() {
    const flightTabs = document.querySelectorAll('.flight-tab');
    flightTabs.forEach(tab => {
        tab.addEventListener('click', () => {
            flightTabs.forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            renderLeaderboard(tab.dataset.flight);
        });
    });
    
    renderLeaderboard('all');
    updatePurseCounter();
}

function updatePurseCounter() {
    const teamCount = TOURNAMENT_DATA.teams.length;
    const totalPurse = teamCount * 1000; // $1000 per team ($500/person)
    
    const purseEl = document.getElementById('total-purse');
    const teamCountEl = document.getElementById('purse-team-count');
    
    if (purseEl) {
        // Animate the counter
        animateValue(purseEl, 0, totalPurse, 1500);
    }
    if (teamCountEl) {
        teamCountEl.textContent = teamCount;
    }
}

function animateValue(el, start, end, duration) {
    const startTime = performance.now();
    const format = (val) => '$' + val.toLocaleString();
    
    function update(currentTime) {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);
        
        // Easing function (ease-out)
        const easeOut = 1 - Math.pow(1 - progress, 3);
        const current = Math.floor(start + (end - start) * easeOut);
        
        el.textContent = format(current);
        
        if (progress < 1) {
            requestAnimationFrame(update);
        }
    }
    
    requestAnimationFrame(update);
}

function getLeaderboardTeamName(team) {
    return `
        <span class="team-player team-player-primary">${formatPlayerName(team.player1)}</span>
        <span class="team-player team-player-secondary">${formatPlayerName(team.player2)}</span>
    `;
}

function getFlightLabel(flight) {
    return FLIGHT_LABELS[flight] || capitalizeFirst(flight || '');
}

function getFlightShortName(flight) {
    const shortNames = {
        titleist: 'T',
        ping: 'P',
        taylormade: 'TM',
        callaway: 'C',
        pxg: 'PXG'
    };
    return shortNames[flight] || getFlightLabel(flight);
}

function renderLeaderboardLastUpdated() {
    const el = document.getElementById('leaderboard-last-updated');
    if (!el) return;

    const timestamp = leaderboardLastUpdatedAt || getLatestLeaderboardTimestamp();
    el.textContent = timestamp ? `Last updated ${formatDateTime(timestamp)}` : 'Last updated when scores sync';
}

function renderLeaderboard(flight) {
    const tbody = document.getElementById('leaderboard-body');
    renderLeaderboardLastUpdated();
    
    // Get teams with standings
    let teamsWithStandings = TOURNAMENT_DATA.teams.map(team => ({
        ...team,
        ...TOURNAMENT_DATA.standings[team.id]
    }));
    
    // Filter by flight if needed
    if (flight !== 'all') {
        teamsWithStandings = teamsWithStandings.filter(t => t.flight === flight);
    }
    
    // Sort by points, then wins
    teamsWithStandings.sort((a, b) => {
        if (b.pointsFor !== a.pointsFor) return b.pointsFor - a.pointsFor;
        const headToHead = getHeadToHeadWinner(a.id, b.id);
        if (headToHead) return headToHead === a.id ? -1 : 1;
        if (b.wins !== a.wins) return b.wins - a.wins;
        return a.losses - b.losses;
    });
    
    tbody.innerHTML = teamsWithStandings.map((team, idx) => `
        <tr class="${idx < 3 ? 'rank-' + (idx + 1) : ''}">
            <td><strong>${idx + 1}</strong></td>
            <td class="team-name">${getLeaderboardTeamName(team)}</td>
            <td>
                ${team.flight ? 
                    `<span class="flight-badge flight-${team.flight}">
                        <span class="flight-label-full">${getFlightLabel(team.flight)}</span>
                        <span class="flight-label-short">${getFlightShortName(team.flight)}</span>
                    </span>` : 
                    '<span style="color:#999">TBD</span>'}
            </td>
            <td>${team.wins}-${team.losses}-${team.ties}</td>
            <td><strong>${team.pointsFor}</strong></td>
            <td>${team.matchesPlayed}</td>
        </tr>
    `).join('');
    
    if (teamsWithStandings.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6" style="text-align:center;padding:2rem;color:#666">
                    ${flight === 'all' ? 'No matches played yet. Season starts April 15!' : 'No teams assigned to this flight yet.'}
                </td>
            </tr>
        `;
    }
}

// Tie breaker #1: head-to-head result between two tied teams
function getHeadToHeadWinner(teamAId, teamBId) {
    const match = TOURNAMENT_DATA.matches.find(m =>
        (m.team1Id === teamAId && m.team2Id === teamBId) || (m.team1Id === teamBId && m.team2Id === teamAId));
    if (!match || match.team1Points === match.team2Points) return null;
    return match.team1Points > match.team2Points ? match.team1Id : match.team2Id;
}

// ==================== Payment ====================
function initPayment() {
    renderPaymentStatus();
    updateVenmoLink();

    const venmoLink = document.getElementById('venmo-link');
    if (venmoLink && !venmoLink.dataset.bound) {
        venmoLink.addEventListener('click', (e) => {
            const webUrl = venmoLink.getAttribute('data-venmo-web');
            const appUrl = venmoLink.getAttribute('data-venmo-app');
            const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '');

            if (!isMobile || !appUrl || !webUrl) return;

            e.preventDefault();
            const fallback = setTimeout(() => {
                window.location.href = webUrl;
            }, 900);

            const onHide = () => {
                clearTimeout(fallback);
                document.removeEventListener('visibilitychange', onHide);
            };

            document.addEventListener('visibilitychange', onHide);
            window.location.href = appUrl;
        });
        venmoLink.dataset.bound = 'true';
    }
}

function updateVenmoLink() {
    const username = TOURNAMENT_DATA.venmo?.username || '@SummerLongHazel';
    const usernameClean = username.replace('@', '');
    const amount = 1000;
    const note = 'Summer Long Hazel Entry Fee';
    const encodedNote = encodeURIComponent(note);
    const webUrl = `https://venmo.com/${usernameClean}?txn=pay&amount=${amount}&note=${encodedNote}`;
    const deepLink = `venmo://paycharge?txn=pay&recipients=${usernameClean}&amount=${amount}&note=${encodedNote}`;
    const venmoLink = document.getElementById('venmo-link');

    document.getElementById('venmo-username').textContent = username;
    venmoLink.href = webUrl;
    venmoLink.setAttribute('data-venmo-web', webUrl);
    venmoLink.setAttribute('data-venmo-app', deepLink);
}

function renderPaymentStatus() {
    const teamsPaid = Object.values(TOURNAMENT_DATA.payments || {}).filter(p => p.paid).length;
    const totalCollected = teamsPaid * 1000;
    const totalExpected = TOURNAMENT_DATA.teams.length * 1000;
    
    document.getElementById('teams-paid').textContent = teamsPaid;
    document.getElementById('total-collected').textContent = `$${totalCollected.toLocaleString()}`;
    document.getElementById('total-expected').textContent = `$${totalExpected.toLocaleString()}`;
    
    const paymentList = document.getElementById('payment-list');
    paymentList.innerHTML = TOURNAMENT_DATA.teams.map(team => {
        const payment = TOURNAMENT_DATA.payments?.[team.id];
        const isPaid = payment?.paid || false;
        
        return `
            <div class="payment-row ${isPaid ? 'paid' : ''}">
                <span class="payment-team">${getTeamFullName(team.id)}</span>
                <span class="payment-badge ${isPaid ? 'paid' : 'unpaid'}">
                    ${isPaid ? '✓ Paid' : 'Unpaid'}
                </span>
            </div>
        `;
    }).join('');
}

function updateVenmoUsername(username) {
    if (!TOURNAMENT_DATA.venmo) TOURNAMENT_DATA.venmo = {};
    TOURNAMENT_DATA.venmo.username = username.startsWith('@') ? username : '@' + username;
    saveData();
    updateVenmoLink();
    showToast('Venmo username updated!', 'success');
}

function renderPaymentManagement() {
    const container = document.getElementById('payment-management');
    const adminVenmoInput = document.getElementById('admin-venmo-username');
    
    if (adminVenmoInput) {
        adminVenmoInput.value = TOURNAMENT_DATA.venmo?.username || '@SummerLongHazel';
    }
    
    container.innerHTML = TOURNAMENT_DATA.teams.map(team => {
        const payment = TOURNAMENT_DATA.payments?.[team.id];
        const isPaid = payment?.paid || false;
        
        return `
            <div class="payment-admin-row">
                <span>${getTeamFullName(team.id)}</span>
                <div class="payment-toggle">
                    <button class="paid-btn ${isPaid ? 'active' : ''}" 
                            onclick="setPaymentStatus(${team.id}, true)">
                        ✓ Paid
                    </button>
                    <button class="unpaid-btn ${!isPaid ? 'active' : ''}" 
                            onclick="setPaymentStatus(${team.id}, false)">
                        Unpaid
                    </button>
                </div>
            </div>
        `;
    }).join('');
}

function setPaymentStatus(teamId, paid) {
    if (!TOURNAMENT_DATA.payments) TOURNAMENT_DATA.payments = {};
    
    TOURNAMENT_DATA.payments[teamId] = {
        paid: paid,
        amount: paid ? 1000 : 0,
        date: paid ? new Date().toISOString().split('T')[0] : null,
        method: 'venmo'
    };
    
    saveData();
    renderPaymentStatus();
    renderPaymentManagement();
    showToast(paid ? 'Payment recorded!' : 'Payment status updated', paid ? 'success' : 'info');
}

// ==================== Score Submission ====================
function initScoreForm() {
    populateTeamSelects();
    
    const form = document.getElementById('score-form');
    form.addEventListener('submit', handleScoreSubmit);
    
    // Set default date to today
    document.getElementById('match-date').valueAsDate = new Date();
    
    // Add listeners for points inputs
    const team1Input = document.getElementById('team1-points-input');
    const team2Input = document.getElementById('team2-points-input');
    
    team1Input.addEventListener('input', validateAndPreviewResult);
    team2Input.addEventListener('input', validateAndPreviewResult);
}

// The admin prompts must enforce the same half-point grid as the player form.
function readPoints(value) {
    const text = value.trim();
    if (!/^(?:\d+(?:\.(?:0*|50*))?|\.(?:0+|50*))$/.test(text)) return NaN;
    const points = Number(text);
    return points <= 20 ? points : NaN;
}

function validateAndPreviewResult() {
    const team1Points = readPoints(document.getElementById('team1-points-input').value);
    const team2Points = readPoints(document.getElementById('team2-points-input').value);
    const total = (team1Points || 0) + (team2Points || 0);
    
    const totalDisplay = document.getElementById('total-display');
    const pointsTotal = document.getElementById('points-total');
    const submitBtn = document.getElementById('submit-btn');
    const resultPreview = document.getElementById('match-result-preview');
    const matchWinner = document.getElementById('match-winner');
    
    totalDisplay.textContent = total;
    
    // Validate total equals 20
    if (team1Points + team2Points === 20) {
        pointsTotal.classList.add('valid');
        pointsTotal.classList.remove('invalid');
        submitBtn.disabled = false;
        resultPreview.style.display = 'block';
        
        // Determine winner
        const team1Select = document.getElementById('team1');
        const team2Select = document.getElementById('team2');
        const team1Name = team1Select.options[team1Select.selectedIndex]?.text || 'Your Team';
        const team2Name = team2Select.options[team2Select.selectedIndex]?.text || 'Opponent';
        
        if (team1Points > team2Points) {
            matchWinner.textContent = team1Name + ' wins!';
        } else if (team2Points > team1Points) {
            matchWinner.textContent = team2Name + ' wins!';
        } else {
            matchWinner.textContent = 'Match tied!';
        }
    } else if (total > 0) {
        pointsTotal.classList.add('invalid');
        pointsTotal.classList.remove('valid');
        submitBtn.disabled = true;
        resultPreview.style.display = 'none';
    } else {
        pointsTotal.classList.remove('valid', 'invalid');
        submitBtn.disabled = true;
        resultPreview.style.display = 'none';
    }
}

function populateTeamSelects() {
    const team1Select = document.getElementById('team1');
    const team2Select = document.getElementById('team2');
    
    const options = TOURNAMENT_DATA.teams.map(team => 
        `<option value="${team.id}">${getTeamFullName(team.id)}</option>`
    ).join('');
    
    team1Select.innerHTML = '<option value="">Select your team...</option>' + options;
    team2Select.innerHTML = '<option value="">Select opponent...</option>' + options;
    
    // Update opponent options when team1 changes
    team1Select.addEventListener('change', () => {
        const team1Id = team1Select.value;
        const filteredOptions = TOURNAMENT_DATA.teams
            .filter(t => t.id !== parseInt(team1Id))
            .map(team => `<option value="${team.id}">${getTeamFullName(team.id)}</option>`)
            .join('');
        team2Select.innerHTML = '<option value="">Select opponent...</option>' + filteredOptions;
    });
}

// Hole-by-hole entry removed - using simplified points entry

async function handleScoreSubmit(e) {
    e.preventDefault();

    if (scoreSubmitInProgress) return;
    
    const team1Id = parseInt(document.getElementById('team1').value);
    const team2Id = parseInt(document.getElementById('team2').value);
    const date = document.getElementById('match-date').value;
    
    if (!team1Id || !team2Id || team1Id === team2Id) {
        showToast('Please select two different teams', 'error');
        return;
    }
    
    // Get points from simplified entry
    const team1Points = readPoints(document.getElementById('team1-points-input').value);
    const team2Points = readPoints(document.getElementById('team2-points-input').value);
    
    // Validate points total 20
    if (team1Points + team2Points !== 20) {
        showToast('Points must total 20', 'error');
        return;
    }
    
    const submitBtn = document.getElementById('submit-btn');
    scoreSubmitInProgress = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting...';

    const match = {
        id: getMatchId(team1Id, team2Id),
        date,
        team1Id,
        team2Id,
        course: COURSE_LABEL,
        team1Points,
        team2Points,
        winner: team1Points > team2Points ? team1Id : (team2Points > team1Points ? team2Id : null),
        verified: true, // Player submissions now post immediately without admin approval
        submittedAt: new Date().toISOString()
    };
    
    upsertLocalMatch(match);
    saveData();
    refreshTournamentViews();

    try {
        await writeSharedScore(match);
        showToast('Match submitted! Leaderboard updated for everyone.', 'success');
    } catch (error) {
        console.error('Shared score submit failed', error);
        showToast('Saved on this device, but shared sync failed. Tell admin to check.', 'error');
    }
    e.target.reset();
    document.getElementById('match-date').valueAsDate = new Date();
    
    // Reset the form
    document.getElementById('team1-points-input').value = '';
    document.getElementById('team2-points-input').value = '';
    scoreSubmitInProgress = false;
    submitBtn.textContent = 'Submit Match Result';
    submitBtn.disabled = true;
    document.getElementById('match-result-preview').style.display = 'none';
    document.getElementById('points-total').classList.remove('valid', 'invalid');
    document.getElementById('total-display').textContent = '0';
}

// ==================== Schedule ====================
function initSchedule() {
    document.getElementById('schedule-flight').addEventListener('change', renderSchedule);
    document.getElementById('schedule-status').addEventListener('change', renderSchedule);
    renderSchedule();
}

function renderSchedule() {
    const flightFilter = document.getElementById('schedule-flight').value;
    const statusFilter = document.getElementById('schedule-status').value;
    const container = document.getElementById('schedule-container');
    
    // Generate all possible matches within each flight
    const allMatches = [];
    const flights = flightFilter === 'all' ? TOURNAMENT_DATA.flights : [flightFilter];
    
    flights.forEach(flight => {
        const flightTeams = TOURNAMENT_DATA.teams.filter(t => t.flight === flight);
        
        for (let i = 0; i < flightTeams.length; i++) {
            for (let j = i + 1; j < flightTeams.length; j++) {
                const team1 = flightTeams[i];
                const team2 = flightTeams[j];
                
                // Check if match exists
                const existingMatch = TOURNAMENT_DATA.matches.find(m => 
                    (m.team1Id === team1.id && m.team2Id === team2.id) ||
                    (m.team1Id === team2.id && m.team2Id === team1.id)
                );
                
                allMatches.push({
                    team1,
                    team2,
                    flight,
                    match: existingMatch,
                    status: existingMatch ? 'completed' : 'pending'
                });
            }
        }
    });
    
    // Filter by status
    const filtered = statusFilter === 'all' ? allMatches : 
        allMatches.filter(m => m.status === statusFilter);
    
    if (filtered.length === 0) {
        container.innerHTML = `
            <div style="text-align:center;padding:2rem;color:#666">
                ${TOURNAMENT_DATA.teams.some(t => t.flight) ? 
                    'No matches found for this filter.' : 
                    'Flights have not been assigned yet. Check back after April 8!'}
            </div>
        `;
        return;
    }
    
    container.innerHTML = filtered.map(m => `
        <div class="match-card ${m.match ? 'match-card-completed' : ''}">
            <div class="match-teams">
                <span class="team-name ${m.match && isMatchWinner(m.match, m.team1.id) ? 'match-winner-team' : ''}">
                    ${getTeamName(m.team1.id)}
                    ${m.match ? renderWinnerBadge(m.match, m.team1.id) : ''}
                </span>
                <span class="match-vs">vs</span>
                <span class="team-name ${m.match && isMatchWinner(m.match, m.team2.id) ? 'match-winner-team' : ''}">
                    ${getTeamName(m.team2.id)}
                    ${m.match ? renderWinnerBadge(m.match, m.team2.id) : ''}
                </span>
            </div>
            <span class="flight-badge flight-${m.flight}">${getFlightLabel(m.flight)}</span>
            ${m.match ? `
                <div class="match-score">
                    <strong>${getMatchPointsForTeam(m.match, m.team1.id)} - ${getMatchPointsForTeam(m.match, m.team2.id)}</strong>
                    <br><small>${getMatchDisplayMeta(m.match)}</small>
                </div>
            ` : ''}
            <span class="match-status status-${m.status}">${capitalizeFirst(m.status)}</span>
        </div>
    `).join('');
}

// ==================== Admin ====================
function initAdmin() {
    // Check if already logged in
    if (sessionStorage.getItem('adminLoggedIn') === 'true') {
        showAdminContent();
    }
}

function checkAdminPassword() {
    const pass = document.getElementById('admin-pass').value;
    if (pass === ADMIN_PASSWORD) {
        sessionStorage.setItem('adminLoggedIn', 'true');
        showAdminContent();
    } else {
        showToast('Invalid password', 'error');
    }
}

function showAdminContent() {
    document.getElementById('admin-login').style.display = 'none';
    document.getElementById('admin-content').style.display = 'block';
    renderPaymentManagement();
    renderFlightAssignment();
    renderPendingScores();
}

function renderFlightAssignment() {
    const container = document.getElementById('flight-assignment');
    
    container.innerHTML = TOURNAMENT_DATA.teams.map(team => `
        <div class="team-flight-row">
            <span>${getTeamFullName(team.id)}</span>
            <select id="flight-${team.id}" onchange="updateTeamFlight(${team.id}, this.value)">
                <option value="">Not Assigned</option>
                <option value="titleist" ${team.flight === 'titleist' ? 'selected' : ''}>Titleist</option>
                <option value="ping" ${team.flight === 'ping' ? 'selected' : ''}>Ping</option>
                <option value="taylormade" ${team.flight === 'taylormade' ? 'selected' : ''}>TaylorMade</option>
                <option value="callaway" ${team.flight === 'callaway' ? 'selected' : ''}>Callaway</option>
                <option value="pxg" ${team.flight === 'pxg' ? 'selected' : ''}>PXG</option>
            </select>
        </div>
    `).join('');
}

function updateTeamFlight(teamId, flight) {
    const team = TOURNAMENT_DATA.teams.find(t => t.id === teamId);
    if (team) {
        team.flight = flight || null;
    }
}

function saveFlightAssignments() {
    saveData();
    showToast('Flight assignments saved!', 'success');
    renderLeaderboard('all');
    renderSchedule();
}

function renderPendingScores() {
    const container = document.getElementById('pending-scores');
    const matches = [...TOURNAMENT_DATA.matches]
        .sort((a, b) => new Date(b.submittedAt || b.date) - new Date(a.submittedAt || a.date));
    
    if (matches.length === 0) {
        container.innerHTML = '<p style="color:#666">No submitted scores yet.</p>';
        return;
    }
    
    container.innerHTML = matches.map(match => `
        <div class="match-card">
            <div>
                <strong>
                    <span class="${isMatchWinner(match, match.team1Id) ? 'match-winner-team' : ''}">
                        ${getTeamName(match.team1Id)}
                        ${renderWinnerBadge(match, match.team1Id)}
                    </span>
                    vs
                    <span class="${isMatchWinner(match, match.team2Id) ? 'match-winner-team' : ''}">
                        ${getTeamName(match.team2Id)}
                        ${renderWinnerBadge(match, match.team2Id)}
                    </span>
                </strong>
                <br>Score: ${match.team1Points} - ${match.team2Points}
                <br><small>${getMatchDisplayMeta(match)}</small>
                <br><small>${match.verified ? 'Posted to standings' : 'Pending verification'}</small>
            </div>
            <div>
                <button class="admin-btn" onclick="editMatchScore(${match.id})">✎ Edit Score</button>
                ${match.verified ? '' : `<button class="admin-btn" onclick="verifyMatch(${match.id})">✓ Verify</button>`}
                <button class="admin-btn" style="background:#dc3545" onclick="rejectMatch(${match.id})">✗ Delete</button>
            </div>
        </div>
    `).join('');
}

async function editMatchScore(matchId) {
    const match = TOURNAMENT_DATA.matches.find(m => m.id === matchId);
    if (!match) return;

    const team1Name = getTeamName(match.team1Id);
    const team2Name = getTeamName(match.team2Id);
    const team1Points = prompt(`Enter points for ${team1Name}`, match.team1Points);
    if (team1Points === null) return;

    const team2Points = prompt(`Enter points for ${team2Name}`, match.team2Points);
    if (team2Points === null) return;

    const parsedTeam1Points = readPoints(team1Points);
    const parsedTeam2Points = readPoints(team2Points);

    if (Number.isNaN(parsedTeam1Points) || Number.isNaN(parsedTeam2Points)) {
        showToast('Enter scores from 0 to 20 in half-point steps', 'error');
        return;
    }

    if (parsedTeam1Points + parsedTeam2Points !== 20) {
        showToast('Points must total 20', 'error');
        return;
    }

    match.team1Points = parsedTeam1Points;
    match.team2Points = parsedTeam2Points;
    match.winner = parsedTeam1Points > parsedTeam2Points ? match.team1Id : (parsedTeam2Points > parsedTeam1Points ? match.team2Id : null);
    match.verified = true;
    match.updatedAt = new Date().toISOString();

    saveData();
    refreshTournamentViews();

    try {
        await writeSharedScore(match);
        showToast('Score updated for everyone!', 'success');
    } catch (error) {
        console.error('Shared score edit failed', error);
        showToast('Updated on this device, but shared sync failed.', 'error');
    }
}

async function verifyMatch(matchId) {
    const match = TOURNAMENT_DATA.matches.find(m => m.id === matchId);
    if (match) {
        match.verified = true;
        saveData();
        refreshTournamentViews();
        try {
            await writeSharedScore(match);
            showToast('Match verified!', 'success');
        } catch (error) {
            console.error('Shared score verify failed', error);
            showToast('Verified on this device, but shared sync failed.', 'error');
        }
    }
}

async function rejectMatch(matchId) {
    TOURNAMENT_DATA.matches = TOURNAMENT_DATA.matches.filter(m => m.id !== matchId);
    saveData();
    refreshTournamentViews();

    try {
        await writeSharedScore({ action: 'delete', id: matchId });
        showToast('Match deleted for everyone', 'error');
    } catch (error) {
        console.error('Shared score delete failed', error);
        showToast('Deleted on this device, but shared sync failed.', 'error');
    }
}

function generateWeeklyUpdate() {
    calculateStandings();
    
    let output = `🏌️ THE SUMMER LONG HAZEL - WEEKLY UPDATE\n`;
    output += `📅 ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}\n\n`;
    
    TOURNAMENT_DATA.flights.forEach(flight => {
        const flightTeams = TOURNAMENT_DATA.teams
            .filter(t => t.flight === flight)
            .map(t => ({ ...t, ...TOURNAMENT_DATA.standings[t.id] }))
            .sort((a, b) => b.pointsFor - a.pointsFor);
        
        if (flightTeams.length === 0) return;
        
        output += `\n📊 ${flight.toUpperCase()} FLIGHT\n`;
        output += `${'─'.repeat(40)}\n`;
        
        flightTeams.forEach((team, idx) => {
            output += `${idx + 1}. ${getTeamName(team.id).padEnd(20)} ${team.wins}-${team.losses}-${team.ties} (${team.pointsFor} pts)\n`;
        });
    });
    
    // Recent matches
    const recentMatches = TOURNAMENT_DATA.matches
        .filter(m => m.verified)
        .sort((a, b) => new Date(b.date) - new Date(a.date))
        .slice(0, 5);
    
    if (recentMatches.length > 0) {
        output += `\n\n🎯 RECENT RESULTS\n`;
        output += `${'─'.repeat(40)}\n`;
        
        recentMatches.forEach(m => {
            const winner = m.winner ? getTeamName(m.winner) : 'TIE';
            output += `${m.date}: ${getTeamName(m.team1Id)} vs ${getTeamName(m.team2Id)} - ${m.team1Points}-${m.team2Points} (${winner})\n`;
        });
    }
    
    output += `\n\nFairways and Greens! ⛳`;
    
    document.getElementById('weekly-update-output').innerHTML = `
        <textarea style="width:100%;height:300px;font-family:monospace;padding:1rem;margin-top:1rem">${output}</textarea>
        <button class="admin-btn" onclick="copyToClipboard(this.previousElementSibling.value)">Copy to Clipboard</button>
    `;
}

function exportData(format) {
    if (format === 'json') {
        const blob = new Blob([JSON.stringify(TOURNAMENT_DATA, null, 2)], { type: 'application/json' });
        downloadBlob(blob, 'summer-long-hazel.json');
    } else if (format === 'csv') {
        let csv = 'Team,Player 1,Player 2,Flight,Wins,Losses,Ties,Points For,Points Against,Matches Played\n';
        TOURNAMENT_DATA.teams.forEach(team => {
            const s = TOURNAMENT_DATA.standings[team.id];
            csv += `"${getTeamName(team.id)}","${team.player1}","${team.player2}","${team.flight || ''}",${s.wins},${s.losses},${s.ties},${s.pointsFor},${s.pointsAgainst},${s.matchesPlayed}\n`;
        });
        const blob = new Blob([csv], { type: 'text/csv' });
        downloadBlob(blob, 'summer-long-hazel.csv');
    }
}

function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}

// ==================== Utilities ====================
function formatPlayerName(name) {
    if (!name) return '';
    const rawName = String(name).trim();
    const canonicalPlayer = TOURNAMENT_DATA.players?.find(player =>
        player.name.toLowerCase() === rawName.toLowerCase()
    );

    if (canonicalPlayer) return canonicalPlayer.name;

    return rawName
        .split(/\s+/)
        .map(part => {
            if (/^\([A-Z]+\)$/.test(part) || /^[A-Z]{2,}$/.test(part)) return part;
            if (/^(Jr\.?|Sr\.?|II|III|IV)$/i.test(part)) {
                return part.replace(/^jr\.?$/i, 'Jr.').replace(/^sr\.?$/i, 'Sr.');
            }
            return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
        })
        .join(' ');
}

function getLastNameLabel(name) {
    const formatted = formatPlayerName(name);
    const parts = formatted.split(/\s+/).filter(part => !/^\(.+\)$/.test(part));
    const suffix = parts[parts.length - 1];

    if (/^(Jr\.|Sr\.|II|III|IV)$/.test(suffix) && parts.length >= 2) {
        return `${parts[parts.length - 2]} ${suffix}`;
    }

    return suffix || formatted;
}

function getBaseLastName(name) {
    return getLastNameLabel(name).replace(/\s+(Jr\.|Sr\.|II|III|IV)$/i, '');
}

function formatTeamShortName(team) {
    const player1 = formatPlayerName(team.player1);
    const player2 = formatPlayerName(team.player2);
    const player1Last = getLastNameLabel(player1);
    const player2Last = getLastNameLabel(player2);

    if (getBaseLastName(player1) === getBaseLastName(player2)) {
        return `${player1} / ${player2}`;
    }

    return `${player1Last} / ${player2Last}`;
}

function getDateOnlyParts(value) {
    if (!value) return null;
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return null;
    return {
        year: Number(match[1]),
        month: Number(match[2]),
        day: Number(match[3])
    };
}

function formatDateOnly(value) {
    const parts = getDateOnlyParts(value);
    if (!parts) return '';
    const date = new Date(parts.year, parts.month - 1, parts.day);
    return date.toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
        year: 'numeric'
    });
}

function formatDateTime(value) {
    return new Date(value).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
    });
}

function formatCourseLabel(course) {
    const label = String(course || '').trim();
    if (!label || label.toLowerCase() === 'carolina golf club') return COURSE_LABEL;
    return label;
}

function getMatchDisplayMeta(match) {
    const dateLabel = formatDateOnly(match.date);
    const courseLabel = formatCourseLabel(match.course);
    return dateLabel ? `${dateLabel} @ ${courseLabel}` : courseLabel;
}

function getLatestLeaderboardTimestamp() {
    const latestTime = Math.max(
        ...TOURNAMENT_DATA.matches
            .map(match => new Date(match.updatedAt || match.submittedAt || 0).getTime())
            .filter(Boolean),
        0
    );

    return latestTime ? new Date(latestTime) : null;
}

function capitalizeFirst(str) {
    return str.charAt(0).toUpperCase() + str.slice(1);
}

function copyToClipboard(text) {
    navigator.clipboard.writeText(text).then(() => {
        showToast('Copied to clipboard!', 'success');
    });
}

function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    document.body.appendChild(toast);
    
    setTimeout(() => {
        toast.remove();
    }, 3000);
}
