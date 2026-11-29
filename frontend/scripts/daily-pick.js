async function loadDailyPick() {
    const section = document.getElementById('dailyPick');
    const badge = document.getElementById('dailyCompleted');
    badge.hidden = true;
    try {
        const { data } = await window.API.stats.getDailyPick();
        for (const type of ['problem', 'lesson']) {
            const item = data[type];
            const card = document.getElementById('daily-' + type);
            card.hidden = !item;
            if (!item) continue;
            card.querySelector('h3').textContent = item.title;
            card.querySelector('.daily-topic').textContent = item.topic || '';
            card.href = type + '.html?id=' + encodeURIComponent(item.id);
        }
        section.hidden = !data.problem && !data.lesson;
        if (data.lesson && window.API.getToken()) {
            const profile = await window.API.users.getProfile();
            badge.hidden = !profile.data.completedLessons?.includes(data.lesson.id);
        }
    } catch (error) {
        console.warn('Daily selection unavailable', error);
    }
}

window.addEventListener('pageshow', loadDailyPick);
