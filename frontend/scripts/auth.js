// Authentication functionality
document.addEventListener('DOMContentLoaded', function() {
    setupAuthEventListeners();
});

function setupAuthEventListeners() {
    const loginForm = document.getElementById('loginForm');
    if (loginForm) {
        loginForm.addEventListener('submit', handleLogin);
    }
    
    const registerForm = document.getElementById('registerForm');
    if (registerForm) {
        registerForm.addEventListener('submit', handleRegister);
    }
}

async function handleLogin(e) {
    e.preventDefault();
    
    const email = document.getElementById('email').value;
    const password = document.getElementById('password').value;
    
    if (!email || !password) {
        showMessage('Please fill in all fields.', 'error');
        return;
    }
    
    const submitBtn = e.target.querySelector('button[type="submit"]');
    showLoading(submitBtn);
    
    try {
        const response = await window.API.auth.login(email, password);
        
        if (response.success) {
            showMessage('Login successful! Redirecting...', 'success');
            const votingEvent = new URLSearchParams(window.location.search).get('votingEvent');
            const destination = /^[a-f0-9]{24}$/i.test(votingEvent || '')
                ? 'events.html?id=' + votingEvent + '&view=vote'
                : '/';
            setTimeout(() => {
                window.location.href = destination;
            }, 1000);
        }
    } catch (error) {
        hideLoading(submitBtn);
        showMessage(error.message || 'Login failed. Please try again.', 'error');
    }
}

async function handleRegister(e) {
    e.preventDefault();
    
    const formData = new FormData(e.target);
    const data = Object.fromEntries(formData);
    
    // Validation
    if (!data.email || !data.password) {
        showMessage('Please fill in all required fields.', 'error');
        return;
    }
    
    if (data.password !== data.confirmPassword) {
        showMessage('Passwords do not match.', 'error');
        return;
    }
    
    if (data.password.length < 6) {
        showMessage('Password must be at least 6 characters long.', 'error');
        return;
    }
    
    const submitBtn = e.target.querySelector('button[type="submit"]');
    showLoading(submitBtn);
    
    try {
        const userData = {
            username: data.username || null, // Allow empty username
            email: data.email,
            password: data.password,
            firstName: data.firstName,
            lastName: data.lastName,
            userType: 'user'
        };
        
        const response = await window.API.auth.register(userData);
        
        if (response.success) {
            showMessage('Registration successful! Redirecting...', 'success');
            setTimeout(() => {
                window.location.href = '/';
            }, 1000);
        }
    } catch (error) {
        hideLoading(submitBtn);
        showMessage(error.message || 'Registration failed. Please try again.', 'error');
    }
}






function showMessage(message, type = 'info') {
    // Remove existing messages
    const existingMessage = document.querySelector('.auth-message');
    if (existingMessage) {
        existingMessage.remove();
    }
    
    // Create message element
    const messageEl = document.createElement('div');
    messageEl.className = `auth-message auth-message-${type}`;
    messageEl.textContent = message;
    
    messageEl.setAttribute('role', type === 'error' ? 'alert' : 'status');

    // Insert message at the top of the form
    const form = document.querySelector('.auth-form') || document.querySelector('.demo-accounts');
    if (form) {
        form.parentNode.insertBefore(messageEl, form);
    }
    
    // Auto-remove after 5 seconds
    setTimeout(() => {
        if (messageEl.parentNode) {
            messageEl.remove();
        }
    }, 5000);
}

function showLoading(button) {
    if (!button) return;
    
    button.disabled = true;
    button.classList.add('loading');
    button.dataset.originalText = button.textContent;
}

function hideLoading(button) {
    if (!button) return;
    
    button.disabled = false;
    button.classList.remove('loading');
    if (button.dataset.originalText) {
        button.textContent = button.dataset.originalText;
    }
}
