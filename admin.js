import { initializeApp } from "https://www.gstatic.com/firebasejs/10.9.0/firebase-app.js";
import { getFirestore, collection, addDoc, query, orderBy, limit, onSnapshot, serverTimestamp, doc, setDoc, updateDoc, deleteDoc, getDocs, where, getDoc } from "https://www.gstatic.com/firebasejs/10.9.0/firebase-firestore.js";
import { getStorage, ref, uploadBytes, getDownloadURL } from "https://www.gstatic.com/firebasejs/10.9.0/firebase-storage.js";

const firebaseConfig = {
    apiKey: "AIzaSyCtOgYu5E5JPqwSvvvD2Vep-9GnJA4KzX0",
    authDomain: "safechat-8b40b.firebaseapp.com",
    projectId: "safechat-8b40b",
    storageBucket: "safechat-8b40b.firebasestorage.app",
    messagingSenderId: "952690125756",
    appId: "1:952690125756:web:447a034f9aa665eb2819b9"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const storage = getStorage(app);

// Globals
let currentAdmin = null; // { id, email, role }
let activeView = "overview";
const unsubs = [];

// =====================
// Custom Toast UX
// =====================
window.showToast = function(msg, type='info') {
    const container = document.getElementById('toast-container');
    if(!container) return;
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    let icon = 'info';
    if(type==='error') icon = 'error_outline';
    if(type==='success') icon = 'check_circle';
    toast.innerHTML = `<span class="material-symbols-rounded" style="font-size:18px;">${icon}</span> ${msg}`;
    container.appendChild(toast);
    setTimeout(() => {
        toast.classList.add('toast-out');
        setTimeout(() => toast.remove(), 300);
    }, 4000);
};

// =====================
// Authentication Flow
// =====================
document.addEventListener('DOMContentLoaded', async () => {
    // Check local storage 
    const storedAdmin = localStorage.getItem('datt_admin_session');
    if(storedAdmin) {
        currentAdmin = JSON.parse(storedAdmin);
        bootDashboard();
    }
    
    // Auth Listener
    document.getElementById('btn-admin-login').addEventListener('click', async () => {
        const email = document.getElementById('input-admin-email').value.trim();
        const pwd = document.getElementById('input-admin-password').value.trim();
        if(!email || !pwd) return showToast("Enter credentials", "error");
        
        try {
            const btn = document.getElementById('btn-admin-login');
            btn.innerText = "Authenticating...";
            
            const q = query(collection(db, "admins"), where("email", "==", email));
            const snap = await getDocs(q);
            
            if(snap.empty) {
                // If the app is brand new, let's instantly seed a super_admin block manually using the first login attempt if it matches a hardcoded "dattpateldp3112@gmail.com" payload
                if(email === "dattpateldp3112@gmail.com" && pwd === "dp31122003") {
                    const docRef = await addDoc(collection(db, "admins"), {
                        email, password: pwd, role: "super_admin", createdAt: serverTimestamp()
                    });
                    currentAdmin = { id: docRef.id, email, role: "super_admin" };
                    localStorage.setItem('datt_admin_session', JSON.stringify(currentAdmin));
                    showToast("Seed admin generated securely", "success");
                    return bootDashboard();
                } else {
                    btn.innerText = "Authorize Access";
                    return showToast("Invalid credentials", "error");
                }
            }
            
            let matched = false;
            snap.forEach(doc => {
                const data = doc.data();
                if(data.password === pwd) {
                    matched = true;
                    currentAdmin = { id: doc.id, email, role: data.role };
                }
            });
            
            if(matched) {
                localStorage.setItem('datt_admin_session', JSON.stringify(currentAdmin));
                showToast("Login authorized", "success");
                bootDashboard();
            } else {
                btn.innerText = "Authorize Access";
                showToast("Invalid password", "error");
            }
        } catch(e) { showToast("Connection failed", "error"); }
    });

    document.getElementById('btn-admin-logout').addEventListener('click', () => {
        currentAdmin = null;
        localStorage.removeItem('datt_admin_session');
        window.location.reload();
    });
});

function bootDashboard() {
    document.getElementById('admin-login-screen').classList.replace('active', 'hidden');
    document.getElementById('admin-dashboard-screen').classList.replace('hidden', 'active');
    
    document.getElementById('admin-name').innerText = currentAdmin.email.split('@')[0];
    const badge = document.getElementById('admin-role');
    badge.innerText = currentAdmin.role;
    if(currentAdmin.role === 'moderator') {
        badge.classList.add('moderator');
        document.getElementById('nav-item-media').style.display = 'none'; // Basic RBAC
    }
    
    initSidebar();
    loadOverview();
}

function switchView(viewName) {
    document.querySelectorAll('.view-section').forEach(el => el.classList.remove('active'));
    
    const target = document.getElementById(`view-${viewName}`);
    if(target) target.classList.add('active');
    
    // Call specific loaders
    switch(viewName) {
        case 'overview': loadOverview(); break;
        case 'users': loadUsers(); break;
        case 'reports': loadReports(); break;
        case 'snapshots': loadSnapshots(); break;
        case 'analytics': loadAnalytics(); break;
        case 'media': if(currentAdmin.role==='super_admin') loadMedia(); break;
    }
}

function initSidebar() {
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            navItems.forEach(n => n.classList.remove('active'));
            item.classList.add('active');
            
            document.getElementById('topbar-title').innerText = item.innerText.trim();
            activeView = item.getAttribute('data-view');
            switchView(activeView);
        });
    });
}

// =====================
// Charts Global Instances
// =====================
let growthChartInstance = null;
let sentimentChartInstance = null;

// =====================
// Overview Logic (Charts & Cards)
// =====================
async function loadOverview() {
    // Stat Cards
    try {
        const usersSnap = await getDocs(collection(db, "users"));
        const matchesSnap = await getDocs(query(collection(db, "matches"), where("status", "==", "active")));
        const reportsSnap = await getDocs(collection(db, "reports"));
        const snapSnap = await getDocs(collection(db, "sessionSnapshots"));
        
        document.getElementById('stat-total-users').innerText = usersSnap.size;
        document.getElementById('stat-active-matches').innerText = matchesSnap.size;
        document.getElementById('stat-total-reports').innerText = reportsSnap.size;
        document.getElementById('stat-snapshots').innerText = snapSnap.size;
        
        // Growth line chart parsing mock
        const dailyCounts = [0, 0, 0, 0, 0, 0, usersSnap.size]; 
        const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
        
        if(growthChartInstance) growthChartInstance.destroy();
        const ctxGrowth = document.getElementById('growthChart').getContext('2d');
        growthChartInstance = new Chart(ctxGrowth, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: 'User Registrations',
                    data: dailyCounts,
                    borderColor: '#3A84EC',
                    backgroundColor: 'rgba(58,132,236,0.6)',
                    borderWidth: 1, borderRadius: 6
                }]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { 
                    y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.05)' } }, 
                    x: { grid: { display: false } } 
                }
            }
        });
        
        // Banned vs Active Pie chart
        let banned = 0; let active = 0;
        usersSnap.forEach(d => d.data().isBanned ? banned++ : active++);
        
        if(sentimentChartInstance) sentimentChartInstance.destroy();
        const ctxSent = document.getElementById('sentimentChart').getContext('2d');
        sentimentChartInstance = new Chart(ctxSent, {
            type: 'doughnut',
            data: {
                labels: ['Active', 'Banned'],
                datasets: [{
                    data: [active, banned],
                    backgroundColor: ['#4CAF50', '#FF4D4F'],
                    borderWidth: 0
                }]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { position: 'bottom', labels: { color: '#B0B0B0' } } }
            }
        });
        
    } catch(e) { }
}

// =====================
// Users Logic
// =====================
function escapeHTML(str) { return document.createElement('div').appendChild(document.createTextNode(str)).parentNode.innerHTML; }

window.toggleBan = async function(uid, currentlyBanned) {
    try {
        await updateDoc(doc(db, "users", uid), { isBanned: !currentlyBanned });
        showToast(currentlyBanned ? "User Unbanned" : "User Banned Successfully", "success");
        loadUsers();
    } catch(e) { showToast("Action failed", "error"); }
};

window.openSnapshotModal = function(url, userIdToBan="") {
    const modal = document.getElementById('preview-modal');
    document.getElementById('modal-img-preview').src = url;
    modal.classList.add('active');
    
    const banBtn = document.getElementById('btn-modal-ban');
    if(userIdToBan) {
        banBtn.style.display = 'block';
        banBtn.onclick = () => { toggleBan(userIdToBan, false); modal.classList.remove('active'); };
    } else {
        banBtn.style.display = 'none';
    }
}
document.getElementById('btn-close-modal').addEventListener('click', () => {
    document.getElementById('preview-modal').classList.remove('active');
});

window.toggleRole = async function(uid, currentRole) {
    const roles = ['user', 'moderator', 'admin'];
    const nextIdx = (roles.indexOf(currentRole || 'user') + 1) % roles.length;
    const nextRole = roles[nextIdx];
    try {
        await updateDoc(doc(db, "users", uid), { role: nextRole });
        showToast(`Role dynamically updated to ${nextRole.toUpperCase()}`, "success");
        loadUsers();
    } catch(e) { showToast("Role update failed", "error"); }
};

document.getElementById('btn-add-user').addEventListener('click', async () => {
    const email = document.getElementById('new-user-email').value.trim();
    const role = document.getElementById('new-user-role').value;
    if(!email) return showToast("Email payload required", "error");
    try {
        await addDoc(collection(db, "users"), {
            email, role,
            name: email.split('@')[0],
            isBanned: false,
            createdAt: serverTimestamp()
        });
        showToast("Access User generated securely", "success");
        document.getElementById('new-user-email').value = '';
        loadUsers();
    } catch(e) { showToast("Failed to forge access identity", "error"); }
});

document.getElementById('search-users').addEventListener('input', loadUsers);
document.getElementById('filter-user-role').addEventListener('change', loadUsers);
document.getElementById('filter-user-gender').addEventListener('change', loadUsers);

async function loadUsers() {
    const tbody = document.getElementById('table-users-body');
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;">Loading database sequences...</td></tr>';
    try {
        const snap = await getDocs(query(collection(db, "users"), orderBy("createdAt", "desc")));
        
        const sfEmail = document.getElementById('search-users').value.toLowerCase();
        const sfRole = document.getElementById('filter-user-role').value;
        const sfGender = document.getElementById('filter-user-gender').value;

        tbody.innerHTML = '';
        if(snap.empty) { tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;">No users registered</td></tr>'; return; }
        
        let count = 0;
        snap.forEach(d => {
            const u = d.data();
            const uRole = u.role || 'user';
            const uGender = u.gender || 'male';
            
            if(sfRole !== 'all' && uRole !== sfRole) return;
            if(sfGender !== 'all' && uGender !== sfGender) return;
            if(sfEmail && !u.email?.toLowerCase().includes(sfEmail) && !u.name?.toLowerCase().includes(sfEmail)) return;
            
            count++;
            const dateStr = u.createdAt ? new Date(u.createdAt.toMillis()).toLocaleDateString() : 'N/A';
            const statHtml = u.isBanned 
                ? '<span class="status banned">Banned</span>' 
                : `<span class="status ${u.isOnline ? 'online' : 'offline'}">${u.isOnline ? 'Online' : 'Offline'}</span>`;
            
            // Map Gender Badge
            const genderBadge = u.gender === 'male' ? ' ♂' : (u.gender === 'female' ? ' ♀' : '');
            
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td>
                    <strong>${escapeHTML(u.name || 'Anonymous')}${genderBadge}</strong><br>
                    <span style="font-size:11px; color:var(--text-secondary);"><span class="material-symbols-rounded" style="font-size:12px; vertical-align:middle;">location_on</span> ${escapeHTML(u.country || 'Unknown')}</span>
                </td>
                <td>
                    <span style="color:var(--text-secondary);">${escapeHTML(u.email || 'N/A')}</span><br>
                    <button class="role-badge" style="border:none; cursor:pointer;" onclick="toggleRole('${d.id}', '${escapeHTML(uRole)}')">${escapeHTML(uRole)}</button>
                </td>
                <td>${statHtml}</td>
                <td style="color:var(--text-secondary);">${dateStr}</td>
                <td>
                    <button class="btn ${u.isBanned ? 'success-solid' : 'danger-solid'}" onclick="toggleBan('${d.id}', ${u.isBanned})" style="padding: 8px 16px; font-size: 13px;">
                        ${u.isBanned ? 'Unban User' : 'Ban User'}
                    </button>
                </td>
            `;
            tbody.appendChild(tr);
        });
        
        if(count === 0) tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;">No accounts matched filter bounds.</td></tr>';
        
    } catch(e) { tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:red;">Failed to retrieve user sequences</td></tr>'; }
}

// =====================
// Reports Logic
// =====================
window.ignoreReport = async function(reportId) {
    try {
        await deleteDoc(doc(db, "reports", reportId));
        showToast("Report cleared", "info");
        loadReports();
    } catch(e) {}
}

async function loadReports() {
    const tbody = document.getElementById('table-reports-body');
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;">Loading...</td></tr>';
    try {
        const snap = await getDocs(query(collection(db, "reports"), orderBy("createdAt", "desc")));
        tbody.innerHTML = '';
        if(snap.empty) { tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;">No active reports</td></tr>'; return; }
        
        snap.forEach(d => {
            const r = d.data();
            const dateStr = r.createdAt ? new Date(r.createdAt.toMillis()).toLocaleString() : 'N/A';
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td style="color:var(--text-secondary);font-size:12px;">${dateStr}</td>
                <td><code>${escapeHTML(r.reportedUserId)}</code></td>
                <td><strong style="color:var(--danger-color);">${escapeHTML(r.reason)}</strong></td>
                <td>
                    ${r.snapshotUrl 
                        ? `<button class="btn glass-btn" onclick="openSnapshotModal('${r.snapshotUrl}', '${r.reportedUserId}')"><span class="material-symbols-rounded" style="font-size:16px;">image</span> View</button>`
                        : '<span class="text-secondary">No image</span>'}
                </td>
                <td>
                    <button class="btn danger-solid" onclick="toggleBan('${r.reportedUserId}', false)">Ban</button>
                    <button class="btn secondary-outlined" onclick="ignoreReport('${d.id}')">Dismiss</button>
                </td>
            `;
            tbody.appendChild(tr);
        });
    } catch(e) {}
}

// =====================
// Snapshots Monitor
// =====================
async function loadSnapshots() {
    const grid = document.getElementById('grid-snapshots');
    grid.innerHTML = '<div style="color:var(--text-secondary);">Loading visual feeds...</div>';
    try {
        const snap = await getDocs(query(collection(db, "sessionSnapshots"), orderBy("createdAt", "desc"), limit(40)));
        grid.innerHTML = '';
        
        if(snap.empty) { grid.innerHTML = '<div>No snapshots logged.</div>'; return; }
        
        snap.forEach(d => {
            const s = d.data();
            const typeColor = s.type === 'manual' ? "var(--danger-color)" : "var(--primary-color)";
            const dateStr = s.createdAt ? new Date(s.createdAt.toMillis()).toLocaleString() : 'N/A';
            
            const card = document.createElement('div');
            card.className = 'snapshot-card';
            card.onclick = () => openSnapshotModal(s.imageUrl, s.userId);
            card.innerHTML = `
                <img src="${s.imageUrl}" alt="Snapshot">
                <div class="snapshot-meta">
                    <p>Type: <strong style="color:${typeColor}; text-transform:uppercase; font-size:11px;">${s.type}</strong></p>
                    <p>Time: <strong>${dateStr}</strong></p>
                    <p>User: <code>${s.userId}</code></p>
                </div>
            `;
            grid.appendChild(card);
        });
    } catch(e) {}
}

// =====================
// Custom Analytics Maps
// =====================
let countryChartInst = null;
let matchesChartInst = null;

async function loadAnalytics() {
    try {
        const usersSnap = await getDocs(collection(db, "users"));
        const matchesSnap = await getDocs(collection(db, "matches"));

        let countryCount = {};
        let cityCount = {};
        
        usersSnap.forEach(d => {
            const u = d.data();
            if(u.country) { countryCount[u.country] = (countryCount[u.country] || 0) + 1; }
            if(u.city && u.country) { 
                const locKey = `${u.city}, ${u.country}`;
                cityCount[locKey] = (cityCount[locKey] || 0) + 1; 
            }
        });

        const sortedCities = Object.entries(cityCount).sort((a,b)=>b[1]-a[1]).slice(0,5);
        document.getElementById('list-top-cities').innerHTML = sortedCities.map(c => 
            `<li style="display:flex; justify-content:space-between; border-bottom:1px solid rgba(255,255,255,0.05); padding-bottom:8px;">
                <span>${escapeHTML(c[0])}</span> <strong style="color:var(--primary-color);">${c[1]} Users</strong>
            </li>`
        ).join('') || '<li>No active city data acquired yet</li>';

        const cLabels = Object.keys(countryCount);
        const cData = Object.values(countryCount);
        if(countryChartInst) countryChartInst.destroy();
        countryChartInst = new Chart(document.getElementById('countryChart').getContext('2d'), {
            type: 'bar',
            data: { labels: cLabels, datasets: [{ label: 'Users', data: cData, backgroundColor: '#3A84EC', borderRadius: 6 }] },
            options: { responsive:true, maintainAspectRatio:false, plugins: { legend:{display:false} }, scales: { y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.05)' } }, x: { grid: { display: false } } } }
        });

        if(matchesChartInst) matchesChartInst.destroy();
        matchesChartInst = new Chart(document.getElementById('matchesCountryChart').getContext('2d'), {
            type: 'bar',
            data: { labels: ['Aggregate Match Loads'], datasets: [{ label: 'Links', data: [matchesSnap.size], backgroundColor: '#4CAF50', borderRadius: 6 }] },
            options: { responsive:true, maintainAspectRatio:false, plugins: { legend:{display:false} }, scales: { y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.05)' } }, x: { grid: { display: false } } } }
        });

    } catch(e) { }
}

// =====================
// Media Manager
// =====================
window.setHomepageMedia = async function(mediaId) {
    try {
        const batch = [];
        const snap = await getDocs(collection(db, "homepageMedia"));
        snap.forEach(d => {
            batch.push(updateDoc(doc(db, "homepageMedia", d.id), { isActive: d.id === mediaId }));
        });
        await Promise.all(batch);
        showToast("Homepage Media Overridden Globally!", "success");
        loadMedia();
    } catch(e) { showToast("Media update failed", "error"); }
}

window.deleteMedia = async function(mediaId) {
    try {
        await deleteDoc(doc(db, "homepageMedia", mediaId));
        showToast("Media removed", "info");
        loadMedia();
    } catch(e) {}
}

async function loadMedia() {
    const grid = document.getElementById('grid-media');
    grid.innerHTML = '<div>Loading available media assets...</div>';
    try {
        const snap = await getDocs(collection(db, "homepageMedia"));
        grid.innerHTML = '';
        if(snap.empty) { grid.innerHTML = '<div class="text-secondary">No media registries exist.</div>'; }
        
        snap.forEach(d => {
            const m = d.data();
            const mediaType = m.type === 'video' ? 'video autoplay loop muted' : 'img';
            
            const card = document.createElement('div');
            card.className = 'media-card';
            card.innerHTML = `
                ${m.isActive ? '<div class="active-badge">Currently Active Default</div>' : ''}
                <${mediaType} src="${m.mediaUrl}"></${mediaType.split(' ')[0]}>
                <div class="media-actions">
                    <button class="btn ${m.isActive ? 'glass-btn disabled' : 'primary-pill'}" ${m.isActive?'disabled':''} onclick="setHomepageMedia('${d.id}')">Set Active</button>
                    <button class="btn icon-btn danger-solid" onclick="deleteMedia('${d.id}')"><span class="material-symbols-rounded">delete</span></button>
                </div>
            `;
            grid.appendChild(card);
        });
    } catch(e) {}
}

// Media Uploader Flow
document.getElementById('btn-trigger-upload').addEventListener('click', () => {
    document.getElementById('media-upload-input').click();
});
document.getElementById('media-upload-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if(!file) return;
    
    showToast("Uploading media asset...", "info");
    try {
        const isVideo = file.type.startsWith('video');
        const stRef = ref(storage, `homepage_media/${Date.now()}_${file.name}`);
        const snapshot = await uploadBytes(stRef, file);
        const url = await getDownloadURL(snapshot.ref);
        
        await addDoc(collection(db, "homepageMedia"), {
            mediaUrl: url,
            type: isVideo ? "video" : "image",
            isActive: false,
            uploadedAt: serverTimestamp()
        });
        
        showToast("Media uploaded successfully!", "success");
        loadMedia();
    } catch(e) { showToast("Upload failed", "error"); }
    e.target.value = ''; // Parse out
});
