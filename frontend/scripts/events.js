(function () {
    const byId = id => document.getElementById(id);
    const api = window.API.events;
    const types = {
        workshop: 'Workshop', webinar: 'Webinar', conference: 'Conference',
        competition: 'Competition', community: 'Community'
    };
    const formats = { online: 'Online', 'in-person': 'In person', hybrid: 'Hybrid' };
    const statuses = { upcoming: 'Upcoming', ongoing: 'In progress', past: 'Past' };
    const dateTime = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeStyle: 'short' });
    const month = new Intl.DateTimeFormat('en', { month: 'short' });
    const dialog = byId('eventEditor');
    const form = byId('eventForm');
    const fields = form.elements;
    const params = new URLSearchParams(window.location.search);
    const eventId = params.get('id');
    const votingPage = params.get('view') === 'vote';
    let events = [];
    let selectedEvent;
    let saving = false;
    let rating;
    let canManageRating = false;
    let ratingBusy = false;
    let ratingUpdating = false;
    let ratingRevision = 0;

    function eventStatus(event, now) {
        if (Date.parse(event.startsAt) > now) return 'upcoming';
        if (Date.parse(event.endsAt) > now) return 'ongoing';
        return 'past';
    }

    function articleUrl(id) {
        return 'events.html?id=' + encodeURIComponent(id);
    }

    function fillList() {
        const now = Date.now();
        const period = byId('eventPeriod').value;
        const category = byId('eventCategory').value;
        const matching = events.map(event => ({ event, status: eventStatus(event, now) }))
            .filter(({ event, status }) => (period === 'all' || status === period) && (category === 'all' || event.type === category))
            .sort((a, b) => {
                if (a.status === 'past' && b.status === 'past') return Date.parse(b.event.startsAt) - Date.parse(a.event.startsAt);
                if (a.status === 'past') return 1;
                if (b.status === 'past') return -1;
                return Date.parse(a.event.startsAt) - Date.parse(b.event.startsAt);
            });

        const list = byId('eventsList');
        const message = byId('eventsListStatus');
        const cards = document.createDocumentFragment();
        for (const { event, status } of matching) {
            const card = byId('eventCard').content.cloneNode(true);
            const date = new Date(event.startsAt);
            const time = card.querySelector('time');
            time.dateTime = event.startsAt;
            time.querySelector('strong').textContent = date.getDate();
            time.querySelector('span').textContent = month.format(date);
            card.querySelector('a').href = articleUrl(event._id);
            card.querySelector('.events-category').textContent = types[event.type];
            card.querySelector('.events-entry-status').textContent = statuses[status];
            card.querySelector('h3').textContent = event.title;
            card.querySelector('.events-entry-summary').textContent = event.summary;
            card.querySelector('.events-entry-meta').textContent = [dateTime.format(date), formats[event.format], event.location].filter(Boolean).join(' · ');
            card.querySelector('.events-entry-meta').append(' · ' + (event.attendeeCount || 0) + ' registered');
            cards.append(card);
        }
        list.replaceChildren(cards);
        message.textContent = events.length ? 'No events match these filters.' : 'No events have been published yet.';
        message.hidden = matching.length > 0;
    }

    function renderArticle(event) {
        selectedEvent = event;
        document.title = event.title + ' - Atomo Schola Events';
        byId('eventArticleType').textContent = types[event.type];
        byId('eventArticleStatus').textContent = statuses[eventStatus(event, Date.now())];
        byId('eventArticleTitle').textContent = event.title;
        byId('eventArticleSummary').textContent = event.summary;

        const cover = byId('eventArticleCover');
        if (event.coverUrl) {
            cover.addEventListener('error', () => { cover.hidden = true; }, { once: true });
            cover.src = event.coverUrl;
            cover.hidden = false;
        }

        const body = byId('eventArticleBody');
        for (const block of event.article.split(/\r?\n\s*\r?\n|\r?\n(?=## )/)) {
            if (!block.trim()) continue;
            const lines = block.trim().split(/\r?\n/);
            if (lines[0].startsWith('## ')) {
                const heading = document.createElement('h2');
                heading.textContent = lines.shift().slice(3);
                body.append(heading);
            }
            if (lines.length) {
                const paragraph = document.createElement('p');
                paragraph.textContent = lines.join('\n');
                body.append(paragraph);
            }
        }

        const facts = byId('eventFacts');
        const details = [
            ['Starts', dateTime.format(new Date(event.startsAt))],
            ['Ends', dateTime.format(new Date(event.endsAt))],
            ['Time zone', Intl.DateTimeFormat().resolvedOptions().timeZone],
            ['Format', formats[event.format]], ['Location', event.location],
            ['Organizer', event.organizer], ['Capacity', event.capacity]
        ];
        for (const [label, value] of details) {
            if (!value) continue;
            const term = document.createElement('dt');
            const description = document.createElement('dd');
            term.textContent = label;
            description.textContent = value;
            facts.append(term, description);
        }
        if (event.registrationUrl && eventStatus(event, Date.now()) !== 'past') {
            const registration = byId('eventRegistration');
            registration.href = event.registrationUrl;
            registration.hidden = false;
        }
        const documentList = byId('eventDocumentList');
        for (const attachment of event.attachments || []) {
            const item = byId('eventDocumentLink').content.cloneNode(true);
            item.querySelector('a').href = attachment.url;
            item.querySelector('span').textContent = attachment.name;
            documentList.append(item);
        }
        byId('eventDocuments').hidden = !documentList.children.length;
        renderAttendance(event);
        byId('eventDetailStatus').hidden = true;
        byId('eventArticle').hidden = false;
    }

    function renderRating(data) {
        rating = data;
        byId('eventRating').hidden = !data.enabled;
        if (!data.enabled) return;
        const round = data.rounds.at(-1);
        const active = round && !round.closed;
        const signedIn = window.API.isAuthenticated();
        const action = byId('ratingRoundAction');
        action.hidden = !canManageRating;
        action.textContent = active ? 'Close round ' + data.rounds.length : 'Start round ' + (data.rounds.length + 1);
        byId('ratingStatus').textContent = !active ? 'Voting is closed.' : round.voted ? 'Your scores were saved.'
            : signedIn ? 'Round ' + data.rounds.length + ' is open. Score every team from 1 to 10.' : 'Sign in to vote.';
        const ballot = byId('ratingBallot');
        ballot.hidden = !active || !signedIn || round.voted;
        if (!ballot.hidden && ballot.dataset.roundId !== round.id) {
            ballot.dataset.roundId = round.id;
            byId('ratingScores').replaceChildren(...data.teams.map(team => {
                const label = document.createElement('label');
                label.textContent = team;
                const select = document.createElement('select');
                select.required = true;
                select.add(new Option('Choose a score', ''));
                for (let score = 1; score <= 10; score++) select.add(new Option(score, score));
                label.append(select);
                return label;
            }));
        }

        function row(values, heading = false) {
            const tr = document.createElement('tr');
            values.forEach((value, index) => {
                const cell = document.createElement(heading || !index ? 'th' : 'td');
                if (cell.tagName === 'TH') cell.scope = heading ? 'col' : 'row';
                cell.textContent = value;
                tr.append(cell);
            });
            return tr;
        }
        byId('ratingResults').hidden = !data.rounds.length;
        byId('ratingResultsHead').replaceChildren(row(['Team',
            ...data.rounds.map((item, index) => 'Round ' + (index + 1) + ' (' + item.voteCount + ' ballots)'), 'Total points'], true));
        byId('ratingResultsBody').replaceChildren(...data.teams.map((team, index) =>
            row([team, ...data.rounds.map(item => item.scores[index]), data.totals[index]])));
    }

    async function refreshRating() {
        if (ratingBusy || ratingUpdating || document.hidden) return;
        ratingBusy = true;
        const revision = ratingRevision;
        try {
            const result = await api.rating(eventId);
            if (revision === ratingRevision) {
                renderRating(result.data);
                byId('eventVotingStatus').hidden = result.data.enabled;
                if (!result.data.enabled) byId('eventVotingStatus').textContent = 'Voting is disabled for this event.';
            }
        } catch (error) {
            if (revision === ratingRevision && !rating) {
                byId('eventVotingStatus').textContent = error.message;
            }
        } finally {
            ratingBusy = false;
        }
    }

    async function updateRating(action, data, button) {
        if (!rating || ratingUpdating || button.disabled) return;
        ratingUpdating = true;
        ratingRevision++;
        button.disabled = true;
        const message = byId('ratingError');
        message.textContent = '';
        try {
            renderRating((await api.updateRating(eventId, action, data)).data);
        } catch (error) {
            message.textContent = error.message;
        } finally {
            button.disabled = false;
            ratingUpdating = false;
        }
    }
    byId('ratingRoundAction').addEventListener('click', event => {
        const round = rating.rounds.at(-1);
        updateRating(round && !round.closed ? 'close' : 'open', { roundId: round?.id }, event.currentTarget);
    });
    byId('ratingBallot').addEventListener('submit', event => {
        event.preventDefault();
        const scores = Array.from(byId('ratingScores').querySelectorAll('select'), select => Number(select.value));
        updateRating('vote', { roundId: event.currentTarget.dataset.roundId, scores }, event.submitter || event.currentTarget.querySelector('button'));
    });

    function renderAttendance(event) {
        const attendees = event.attendees || [];
        const joined = attendees.some(person => person._id === window.API.getUser()?._id);
        const ended = eventStatus(event, Date.now()) === 'past';
        const full = event.capacity != null && attendees.length >= event.capacity;
        const button = byId('joinEvent');
        const positions = event.positions || [];
        const choices = byId('eventPositions');
        choices.querySelectorAll('label').forEach(label => label.remove());
        choices.hidden = joined || ended || !positions.length;
        const role = window.API.getUser()?.userType;
        for (const position of positions) {
            const count = attendees.filter(person => person.position === position._id).length;
            const label = document.createElement('label');
            const input = document.createElement('input');
            input.type = 'radio';
            input.name = 'eventPosition';
            input.value = position._id;
            const qualified = !role || role === 'owner' || role === position.minimumRole || position.minimumRole === 'user'
                || (role === 'staff' && position.minimumRole !== 'owner');
            input.disabled = !qualified || (position.capacity != null && count >= position.capacity);
            const details = [position.description, position.capacity ? count + '/' + position.capacity + ' places taken' : '',
                position.minimumRole !== 'user' ? 'Minimum role: ' + position.minimumRole : ''].filter(Boolean);
            const title = document.createElement('strong');
            title.textContent = position.name;
            const description = document.createElement('small');
            description.textContent = details.join(' · ');
            label.append(input, title, description);
            choices.append(label);
        }
        const available = choices.querySelector('input:not(:disabled)');
        if (available) available.checked = true;
        button.disabled = ended || (!joined && (full || (positions.length > 0 && !available)));
        button.textContent = ended ? 'Registration closed' : joined ? 'Withdraw registration' : full ? 'Event full'
            : window.API.isAuthenticated() ? 'Join event' : 'Sign in to join';
        byId('participantCount').textContent = event.capacity ? attendees.length + ' / ' + event.capacity : attendees.length;
        byId('eventAttendees').replaceChildren(...attendees.map(person => {
            const entry = document.createElement('li');
            const position = positions.find(item => item._id === person.position);
            const ownCode = person.code && person._id === window.API.getUser()?._id;
            entry.textContent = [person.username || 'Member', position?.name || 'Participant',
                ownCode ? 'Your code: ' + person.code : person.code].filter(Boolean).join(' · ');
            return entry;
        }));
        byId('attendanceMessage').textContent = attendees.length ? '' : 'No participants yet.';
    }

    byId('joinEvent').addEventListener('click', async () => {
        if (!window.API.isAuthenticated()) {
            window.location.assign('login.html');
            return;
        }
        byId('joinEvent').disabled = true;
        try {
            const joined = selectedEvent.attendees?.some(person => person._id === window.API.getUser()?._id);
            if (joined) await api.withdraw(eventId);
            else await api.register(eventId, byId('eventPositions').querySelector(':checked')?.value);
            selectedEvent = (await api.get(eventId)).data;
            renderAttendance(selectedEvent);
            byId('attendanceMessage').textContent = joined ? 'Registration withdrawn.' : 'You are registered.';
        } catch (error) {
            byId('joinEvent').disabled = false;
            byId('attendanceMessage').textContent = error.message;
        }
    });

    byId('deleteEvent').addEventListener('click', async () => {
        if (!window.confirm('Delete "' + selectedEvent.title + '" and its registration list?')) return;
        byId('deleteEvent').disabled = true;
        try {
            await api.remove(eventId);
            window.location.assign('events.html');
        } catch (error) {
            byId('deleteEvent').disabled = false;
            byId('eventDetailStatus').textContent = error.message;
            byId('eventDetailStatus').hidden = false;
        }
    });

    function localDateInput(value) {
        const date = new Date(value);
        const localTime = date.getTime() - date.getTimezoneOffset() * 60000;
        return new Date(localTime).toISOString().slice(0, 16);
    }

    function updateLocationRequirement() {
        fields.location.required = fields.format.value !== 'online';
    }

    function addPosition(position = {}) {
        const row = byId('positionTemplate').content.firstElementChild.cloneNode(true);
        if (position._id) row.dataset.id = position._id;
        for (const input of row.querySelectorAll('[data-field]')) {
            if (position[input.dataset.field] != null) input.value = position[input.dataset.field];
        }
        row.querySelector('button').onclick = () => row.remove();
        byId('positionRows').append(row);
    }
    byId('addPosition').onclick = () => addPosition();

    function addDocument(attachment = {}) {
        const row = byId('eventDocumentRow').content.firstElementChild.cloneNode(true);
        const name = row.querySelector('.event-document-name');
        name.value = attachment.name || '';
        row.querySelector('.event-document-url').value = attachment.url || '';
        row.querySelector('button').addEventListener('click', () => {
            row.remove();
            byId('addEventDocument').focus();
        });
        byId('eventDocumentRows').append(row);
        return name;
    }

    byId('addEventDocument').addEventListener('click', () => addDocument().focus());

    function addRatingTeam(name = '', locked = false) {
        const row = document.createElement('div');
        row.className = 'rating-team-row';
        const label = document.createElement('label');
        label.textContent = 'Team name';
        const input = document.createElement('input');
        input.value = name;
        input.maxLength = 80;
        input.required = byId('enableEventRating').checked;
        input.disabled = locked;
        label.append(input);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'events-button events-delete';
        remove.textContent = 'Remove team';
        remove.hidden = locked;
        remove.addEventListener('click', () => row.remove());
        row.append(label, remove);
        byId('eventTeamRows').append(row);
        return input;
    }
    byId('addEventTeam').addEventListener('click', () => addRatingTeam().focus());
    byId('enableEventRating').addEventListener('change', event => {
        byId('eventRatingTeams').hidden = !event.target.checked;
        for (const input of byId('eventTeamRows').querySelectorAll('input')) input.required = event.target.checked;
    });

    function openEditor(event) {
        form.reset();
        const locked = Boolean(event?.ratingRoundCount || rating?.rounds.length);
        byId('enableEventRating').checked = Boolean(event?.ratingEnabled);
        byId('enableEventRating').disabled = locked;
        byId('eventRatingTeams').hidden = !event?.ratingEnabled;
        byId('addEventTeam').hidden = locked;
        byId('eventTeamsLocked').hidden = !locked;
        byId('eventTeamRows').replaceChildren();
        for (const team of event?.ratingTeams || []) addRatingTeam(team, locked);
        byId('eventDocumentRows').replaceChildren();
        for (const attachment of event?.attachments || []) addDocument(attachment);
        byId('positionRows').replaceChildren();
        (event?.positions || []).forEach(addPosition);
        byId('eventFormError').hidden = true;
        byId('eventEditorTitle').textContent = event ? 'Edit event' : 'New event';
        byId('saveEvent').textContent = event ? 'Save changes' : 'Publish event';
        if (event) {
            for (const input of fields) {
                if (input.name) input.value = event[input.name] ?? '';
            }
            fields.startsAt.value = localDateInput(event.startsAt);
            fields.endsAt.value = localDateInput(event.endsAt);
        }
        updateLocationRequirement();
        dialog.showModal();
    }

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (saving) return;
        const data = Object.fromEntries(new FormData(form));
        data.ratingEnabled = byId('enableEventRating').checked;
        data.ratingTeams = Array.from(byId('eventTeamRows').querySelectorAll('input'), input => input.value.trim()).filter(Boolean);
        data.attachments = Array.from(byId('eventDocumentRows').children, row => ({
            name: row.querySelector('.event-document-name').value.trim(),
            url: row.querySelector('.event-document-url').value.trim()
        }));
        data.positions = Array.from(byId('positionRows').children, row => {
            const position = {};
            if (row.dataset.id) position._id = row.dataset.id;
            for (const input of row.querySelectorAll('[data-field]')) position[input.dataset.field] = input.value;
            position.capacity = position.capacity ? Number(position.capacity) : null;
            return position;
        });
        const errorMessage = byId('eventFormError');
        errorMessage.hidden = true;
        byId('saveEvent').disabled = true;
        saving = true;
        try {
            data.startsAt = new Date(data.startsAt).toISOString();
            data.endsAt = new Date(data.endsAt).toISOString();
            data.capacity = data.capacity ? Number(data.capacity) : null;
            const result = await api.save(data, selectedEvent?._id);
            window.location.assign(articleUrl(result.data._id));
        } catch (error) {
            errorMessage.textContent = error.message || 'Could not save the event.';
            errorMessage.hidden = false;
            saving = false;
            byId('saveEvent').disabled = false;
        }
    });

    byId('closeEventEditor').addEventListener('click', () => { if (!saving) dialog.close(); });
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
    fields.format.addEventListener('change', updateLocationRequirement);
    byId('createEvent').addEventListener('click', () => openEditor());
    byId('editEvent').addEventListener('click', () => openEditor(selectedEvent));
    byId('eventTimeZone').textContent = 'Times use your local time zone (' + Intl.DateTimeFormat().resolvedOptions().timeZone + ').';
    for (const [value, label] of Object.entries(types)) {
        byId('eventCategory').add(new Option(label, value));
        fields.type.add(new Option(label, value));
    }

    const permissions = window.API.isAuthenticated()
        ? api.permissions().then(result => result.data.canManage).catch(() => false)
        : Promise.resolve(false);

    if (eventId && votingPage) {
        byId('eventsDirectory').hidden = true;
        byId('eventVotingPage').hidden = false;
        byId('backToEvent').href = articleUrl(eventId);
        Promise.all([api.get(eventId), permissions]).then(([result, canManage]) => {
            canManageRating = canManage;
            byId('eventVotingTitle').textContent = result.data.title;
            document.title = result.data.title + ' - Event voting';
            refreshRating();
            setInterval(refreshRating, 5000);
        }).catch(error => { byId('eventVotingStatus').textContent = error.message; });
    } else if (eventId) {
        byId('eventsDirectory').hidden = true;
        byId('eventDetails').hidden = false;
        api.get(eventId).then(result => {
            renderArticle(result.data);
            if (result.data.ratingEnabled) {
                const link = byId('openEventVoting');
                link.href = articleUrl(eventId) + '&view=vote';
                link.hidden = false;
            }
            permissions.then(canManage => {
                byId('editEvent').hidden = !canManage;
                byId('deleteEvent').hidden = !canManage;
            });
        }).catch(error => { byId('eventDetailStatus').textContent = error.message; });
    } else {
        permissions.then(canManage => { byId('createEvent').hidden = !canManage; });
        api.list().then(result => {
            events = result.data;
            byId('eventPeriod').addEventListener('change', fillList);
            byId('eventCategory').addEventListener('change', fillList);
            fillList();
        }).catch(error => { byId('eventsListStatus').textContent = error.message; });
    }
})();
