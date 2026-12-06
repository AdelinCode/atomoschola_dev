async function showHomeEvent() {
    try {
        const { data: events } = await window.API.events.list();
        const now = Date.now();
        const available = events.filter(event => Date.parse(event.endsAt) > now)
            .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
        const event = available.find(item => Date.parse(item.startsAt) <= now) || available[0];
        if (!event) return;

        const start = new Date(event.startsAt);
        const date = document.getElementById('homeEventDate');
        date.dateTime = event.startsAt;
        date.querySelector('strong').textContent = start.getDate();
        date.querySelector('span').textContent = start.toLocaleDateString('en', { month: 'short' });
        date.hidden = false;

        const status = document.getElementById('homeEventStatus');
        status.textContent = start.getTime() <= now ? 'In progress' : 'Next event';
        status.hidden = false;
        document.getElementById('homeEventTitle').textContent = event.title;
        const meta = document.getElementById('homeEventMeta');
        const place = event.location || (event.format === 'online' ? 'Online' : '');
        meta.textContent = [start.toLocaleString('en', {
            dateStyle: 'medium', timeStyle: 'short'
        }), place].filter(Boolean).join(' · ');
        meta.hidden = false;
        const link = document.getElementById('homeEventLink');
        link.href = 'events.html?id=' + encodeURIComponent(event._id);
        link.querySelector('span').textContent = 'Event details';
    } catch (error) {
        console.warn('Could not load the featured event', error);
    }
}

showHomeEvent();
