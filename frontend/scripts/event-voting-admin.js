import { qrcode } from './vendor/qrcode.mjs';

const byId = id => document.getElementById(id);

export function initVotingAdmin(eventTitle, votingUrl) {
    byId('eventVotingAdminTitle').textContent = eventTitle;
    byId('votingPresentationEvent').textContent = eventTitle;
    byId('publicVotingLink').href = votingUrl;

    const qrButton = byId('presentVotingQr');
    const qrImage = byId('adminVotingQr');
    try {
        const code = qrcode(0, 'M');
        code.addData(votingUrl);
        code.make();
        qrImage.src = code.createDataURL(12, 48);
        qrButton.disabled = false;
    } catch {
        qrImage.hidden = true;
        const error = byId('adminQrError');
        error.textContent = 'Could not generate the QR code. You can still open the voting page.';
        error.hidden = false;
    }

    const dialog = byId('votingPresentationDialog');
    const presentation = byId('votingPresentation');
    const presentationBody = byId('votingPresentationBody');
    const timerActions = byId('votingPresentationActions');
    const timerShortcut = byId('switchPresentationToTimer');
    const qrShortcut = byId('switchPresentationToQr');
    const previousPremise = byId('previousVotingPremise');
    const nextPremise = byId('nextVotingPremise');
    const returnToPremise = byId('returnToVotingPremise');
    const premiseButtons = [...byId('votingPremises').querySelectorAll('[data-voting-premise]')];
    const closeButton = byId('closeVotingPresentation');
    const timer = initVotingTimer();
    let premiseIndex = -1;

    function present(stage, title, view, focusTarget) {
        const alreadyOpen = dialog.open;
        const clone = stage.cloneNode(true);
        clone.lang = stage.closest('[lang]')?.lang || 'en';
        clone.removeAttribute('id');
        clone.querySelector('[id]')?.removeAttribute('id');
        presentationBody.replaceChildren(clone);
        byId('votingPresentationTitle').textContent = title;
        byId('votingPresentationTitle').lang = clone.lang;
        byId('votingPresentationAnnouncement').lang = clone.lang;
        byId('votingPresentationAnnouncement').textContent = alreadyOpen ? title : '';
        timerActions.hidden = view !== 'timer';
        timerShortcut.hidden = view !== 'premise';
        qrShortcut.hidden = view === 'qr' || qrButton.disabled;
        previousPremise.hidden = nextPremise.hidden = view !== 'premise';
        previousPremise.disabled = premiseIndex <= 0;
        nextPremise.disabled = premiseIndex >= premiseButtons.length - 1;
        returnToPremise.hidden = view !== 'timer' || premiseIndex < 0;
        if (!returnToPremise.hidden) {
            returnToPremise.textContent = 'Înapoi la premisa ' + premiseButtons[premiseIndex].dataset.votingPremise;
        }
        timer.render();
        if (alreadyOpen) {
            (focusTarget ?? (view === 'timer' ? byId('togglePresentedTimer') : closeButton)).focus();
        } else {
            dialog.showModal();
            if (document.fullscreenEnabled) presentation.requestFullscreen().catch(() => {});
        }
    }

    const presentQr = () => present(byId('adminQrStage'), 'Scan to vote', 'qr');
    const presentTimer = () => present(byId('adminTimerStage'), 'Countdown timer', 'timer');
    qrButton.addEventListener('click', presentQr);
    qrShortcut.addEventListener('click', presentQr);
    timerShortcut.addEventListener('click', presentTimer);
    byId('presentVotingTimer').addEventListener('click', () => {
        if (!timer.validate()) return;
        premiseIndex = -1;
        presentTimer();
    });

    function presentPremise(index, focusTarget) {
        const button = premiseButtons[index];
        if (!button) return;
        premiseIndex = index;
        const premise = button.closest('.voting-premise-item').querySelector('.voting-premise');
        present(premise, 'Premisa ' + button.dataset.votingPremise, 'premise', focusTarget);
    }

    premiseButtons.forEach((button, index) => {
        button.addEventListener('click', () => presentPremise(index));
    });
    previousPremise.addEventListener('click', () => presentPremise(premiseIndex - 1, premiseIndex === 1 ? nextPremise : previousPremise));
    nextPremise.addEventListener('click', () => presentPremise(premiseIndex + 1, premiseIndex === premiseButtons.length - 2 ? previousPremise : nextPremise));
    returnToPremise.addEventListener('click', () => presentPremise(premiseIndex, timerShortcut));
    closeButton.addEventListener('click', () => dialog.close());
    presentation.addEventListener('fullscreenchange', () => {
        if (dialog.open && document.fullscreenElement !== presentation) dialog.close();
    });
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        presentationBody.replaceChildren();
        if (document.fullscreenElement === presentation) document.exitFullscreen().catch(() => {});
    });
}

function initVotingTimer() {
    const form = byId('votingTimerForm');
    const minutes = byId('votingTimerMinutes');
    const seconds = byId('votingTimerSeconds');
    const presets = [...form.querySelectorAll('[data-voting-preset]')];
    const toggles = [byId('toggleVotingTimer'), byId('togglePresentedTimer')];
    const error = byId('votingTimerError');
    let duration = 150_000;
    let remaining = duration;
    let state = 'ready';
    let deadline;
    let interval;

    function render(updateControls = true) {
        const total = Math.ceil(remaining / 1000);
        const time = String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
        const label = { ready: 'Ready', running: 'Time remaining', paused: 'Paused', finished: 'Time is up' }[state];
        for (const clock of document.querySelectorAll('[data-voting-clock]')) {
            clock.style.setProperty('--clock-progress', String(remaining / duration));
            const digits = clock.querySelector('.voting-clock-digits');
            if (digits.textContent !== time) {
                digits.textContent = time;
                clock.style.setProperty('--clock-length', String(time.length));
            }
            if (clock.dataset.state !== state) {
                clock.dataset.state = state;
                clock.querySelector('.voting-clock-state').textContent = label;
            }
        }
        if (!updateControls) return;
        for (const button of toggles) {
            button.textContent = { ready: 'Start', running: 'Pause', paused: 'Resume', finished: 'Start again' }[state];
        }
        for (const field of [minutes, seconds, ...presets]) field.disabled = state === 'running';
        for (const preset of presets) preset.setAttribute('aria-pressed', String(Number(preset.dataset.votingPreset) * 1000 === duration));
    }

    function stop() {
        clearInterval(interval);
    }

    function announce(message) {
        const id = byId('votingPresentationDialog').open ? 'votingPresentationAnnouncement' : 'votingTimerAnnouncement';
        const announcement = byId(id);
        announcement.lang = 'en';
        announcement.textContent = message;
    }

    function tick() {
        remaining = Math.max(0, deadline - Date.now());
        if (!remaining) {
            stop();
            state = 'finished';
            announce('Time is up.');
        }
        render(state === 'finished');
    }

    function readDuration() {
        const value = (minutes.valueAsNumber * 60 + seconds.valueAsNumber) * 1000;
        return minutes.validity.valid && seconds.validity.valid &&
            Number.isSafeInteger(value + Date.now()) && value > 0 ? value : null;
    }

    function validate() {
        if (state === 'running') return true;
        const valid = readDuration() !== null;
        error.hidden = valid;
        error.textContent = valid ? '' : 'Enter a positive duration using whole minutes and seconds.';
        return valid;
    }

    function reset() {
        stop();
        duration = readDuration() ?? duration;
        remaining = duration;
        state = 'ready';
        announce('');
        render();
    }

    function toggle(fromPresentation = false) {
        if (state === 'running') {
            tick();
            if (state === 'running') {
                stop();
                state = 'paused';
                render();
            }
            return;
        }
        if (!fromPresentation && !validate()) return;
        if (state !== 'paused') reset();
        deadline = Date.now() + remaining;
        state = 'running';
        announce('');
        render();
        interval = setInterval(tick, 100);
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        toggle();
    });
    byId('togglePresentedTimer').addEventListener('click', () => toggle(true));
    for (const id of ['resetVotingTimer', 'resetPresentedTimer']) byId(id).addEventListener('click', reset);
    for (const input of [minutes, seconds]) input.addEventListener('input', () => {
        if (readDuration() === null) return;
        validate();
        reset();
    });
    for (const preset of presets) preset.addEventListener('click', () => {
        const total = Number(preset.dataset.votingPreset);
        minutes.value = Math.floor(total / 60);
        seconds.value = total % 60;
        validate();
        reset();
    });
    render();
    return { render, validate };
}
