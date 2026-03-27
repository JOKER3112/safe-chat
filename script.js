import { initializeApp } from "https://www.gstatic.com/firebasejs/10.9.0/firebase-app.js";
import { getAuth, signInWithPopup, GoogleAuthProvider, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.9.0/firebase-auth.js";
import { getFirestore, collection, addDoc, query, orderBy, limit, onSnapshot, serverTimestamp, doc, setDoc, updateDoc, deleteDoc, getDocs, where, getDoc, getCountFromServer } from "https://www.gstatic.com/firebasejs/10.9.0/firebase-firestore.js";
import { getStorage, ref, uploadString, getDownloadURL } from "https://www.gstatic.com/firebasejs/10.9.0/firebase-storage.js";

const firebaseConfig = {
    apiKey: "AIzaSyCtOgYu5E5JPqwSvvvD2Vep-9GnJA4KzX0",
    authDomain: "safechat-8b40b.firebaseapp.com",
    projectId: "safechat-8b40b",
    storageBucket: "safechat-8b40b.firebasestorage.app",
    messagingSenderId: "952690125756",
    appId: "1:952690125756:web:447a034f9aa665eb2819b9"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);
const provider = new GoogleAuthProvider();

let currentUser = null;
let currentQueueDocId = null;
let currentMatchId = null;
let matchedUserId = null;
let currentMatchDocUnsubscribe = null;
let pollingInterval = null;
let pollCount = 0;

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
// Synthetic WebAudio UX
// =====================
const AudioEngine = {
    ctx: null,
    init() { if(!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)(); },
    playTone(freq, type, duration, vol) {
        if(!this.ctx) return;
        if(this.ctx.state === 'suspended') this.ctx.resume();
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = type; osc.frequency.setValueAtTime(freq, this.ctx.currentTime);
        gain.gain.setValueAtTime(vol, this.ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, this.ctx.currentTime + duration);
        osc.connect(gain); gain.connect(this.ctx.destination);
        osc.start(); osc.stop(this.ctx.currentTime + duration);
    },
    playMatch() {
        this.init();
        this.playTone(600, 'sine', 0.1, 0.1);
        setTimeout(() => this.playTone(800, 'sine', 0.15, 0.1), 100);
    },
    playMessage() {
        this.init();
        this.playTone(900, 'sine', 0.1, 0.05);
    },
    playEnd() {
        this.init();
        this.playTone(400, 'sine', 0.15, 0.1);
        setTimeout(() => this.playTone(250, 'sine', 0.2, 0.1), 150);
    }
};


// =====================
// Moderation Service
// =====================
let autoSnapshotInterval = null;

const ModerationService = {
    async captureFrame() {
        const remoteVideoElements = document.getElementById('remote-video-bg').getElementsByTagName('video');
        if(!remoteVideoElements || remoteVideoElements.length === 0) return null;
        const video = remoteVideoElements[0];
        
        try {
            const canvas = document.createElement('canvas');
            const targetWidth = 480;
            const targetHeight = (video.videoHeight / video.videoWidth) * targetWidth;
            canvas.width = targetWidth;
            canvas.height = targetHeight || 360;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL('image/jpeg', 0.6);
        } catch(e) { return null; }
    },

    async uploadSnapshot(base64Str, matchId, type) {
        if(!base64Str) return null;
        try {
            const fileName = `snapshots/${matchId}_${Date.now()}_${type}.jpg`;
            const storageRef = ref(storage, fileName);
            await uploadString(storageRef, base64Str, 'data_url');
            return await getDownloadURL(storageRef);
        } catch(e) { return null; }
    },

    startAutoSnapshots() {
        this.stopAutoSnapshots();
        autoSnapshotInterval = setInterval(async () => {
            if(currentMatchId && currentState === 'connected') {
                const base64 = await this.captureFrame();
                if(base64) {
                    const matchIdMem = currentMatchId;
                    const userIdMem = matchedUserId;
                    this.uploadSnapshot(base64, matchIdMem, "auto").then(url => {
                        if(url && matchIdMem === currentMatchId) {
                            addDoc(collection(db, "sessionSnapshots"), {
                                matchId: matchIdMem,
                                userId: userIdMem,
                                imageUrl: url,
                                type: "auto",
                                createdAt: serverTimestamp()
                            }).catch(()=>{});
                        }
                    });
                }
            }
        }, 30000); // 30 seconds
    },

    stopAutoSnapshots() {
        if(autoSnapshotInterval) { clearInterval(autoSnapshotInterval); autoSnapshotInterval = null; }
    }
};

// =====================
// DB Service
// =====================
const DBService = {
    async getUserData(uid) {
        try {
            const snap = await getDoc(doc(db, "users", uid));
            return snap.exists() ? snap.data() : null;
        } catch (e) { return null; }
    },
    async saveUserProfile(uid, data) {
        await setDoc(doc(db, "users", uid), { ...data, userId: uid }, { merge: true });
    },
    async setOnlineStatus(uid, isOnline) {
        if (!uid) return;
        try { await updateDoc(doc(db, "users", uid), { isOnline }); } catch (e) { }
    },
    async reportUser(reason) {
        if (!currentUser || !matchedUserId) return;
        try {
            await addDoc(collection(db, "reports"), {
                reportedUserId: matchedUserId,
                reportedBy: currentUser.uid,
                reason,
                createdAt: serverTimestamp()
            });
            // Auto-ban threshold verification
            const q = query(collection(db, "reports"), where("reportedUserId", "==", matchedUserId));
            const snap = await getDocs(q);
            if (snap.size >= 3) {
                await updateDoc(doc(db, "users", matchedUserId), { isBanned: true });
            }
        } catch(e) {}
    },
    async blockUser(uid) {
        if (!currentUser || !uid) return;
        try {
            const me = await this.getUserData(currentUser.uid);
            const blocks = me.blockedUsers || [];
            if(!blocks.includes(uid)) blocks.push(uid);
            await updateDoc(doc(db, "users", currentUser.uid), { blockedUsers: blocks });
        } catch(e) {}
    },
    async getOnlineCount() {
        try {
            const snap = await getCountFromServer(query(collection(db, "users"), where("isOnline", "==", true)));
            return snap.data().count;
        } catch(e) { return 0; }
    }
};

// =====================
// Social & Inbox Service
// =====================
const SocialService = {
    renderReaction(emoji) {
        const span = document.createElement('span');
        span.className = 'floating-reaction';
        span.innerText = emoji;
        span.style.left = `${Math.random() * 40 + 30}%`;
        document.getElementById('remote-video-container').appendChild(span);
        setTimeout(() => span.remove(), 2500);
    },
    async sendReaction(emoji) {
        if(!currentMatchId) return;
        this.renderReaction(emoji);
        try {
            await updateDoc(doc(db, "matches", currentMatchId), {
                latestReaction: { emoji, uid: currentUser.uid, ts: Date.now() }
            });
        } catch(e) {}
    }
};

// =====================
// AGORA WEB SDK LOGIC
// =====================
const AGORA_APP_ID = "eb78961e639447c5a7550cfa37a26683"; // Generic Demo ID
let agoraClient = null;
let localAudioTrack = null;
let localVideoTrack = null;

try {
    agoraClient = AgoraRTC.createClient({ mode: "rtc", codec: "vp8" });
    agoraClient.on("user-published", async (user, mediaType) => {
        await agoraClient.subscribe(user, mediaType);
        if (mediaType === "video") {
            const remoteBg = document.getElementById('remote-video-bg');
            remoteBg.innerHTML = '';
            user.videoTrack.play(remoteBg);
        }
        if (mediaType === "audio") {
            user.audioTrack.play();
        }
    });
} catch (e) { }

async function joinAgoraChannel(channelName) {
    if (!agoraClient) return;
    try {
        await agoraClient.join(AGORA_APP_ID, channelName, null, currentUser.uid);
        const tracks = await AgoraRTC.createMicrophoneAndCameraTracks();
        localAudioTrack = tracks[0];
        localVideoTrack = tracks[1];

        const localBg = document.getElementById('local-video-bg');
        localBg.innerHTML = '';
        localVideoTrack.play(localBg);

        await agoraClient.publish([localAudioTrack, localVideoTrack]);
        
        // Show video fade
        document.getElementById('remote-video-container').classList.remove('bg-hidden');
        document.getElementById('chat-top-bar').style.opacity = '1';
        
    } catch (e) {
        // SDK error swallowed
        showToast("Camera or Microphone access denied", "error");
        
        document.getElementById('state-spinner').classList.add('hidden');
        document.getElementById('state-icon-container').classList.remove('hidden');
        document.getElementById('state-icon').innerText = "videocam_off";
        document.getElementById('state-text').innerText = "Camera Denied";
        document.getElementById('state-subtext').innerText = "Please allow permissions to continue";
        document.getElementById('btn-device-retry').classList.remove('hidden');
        document.getElementById('btn-cancel-match').classList.remove('hidden');
        
        throw e;
    }
}

async function leaveAgoraChannel() {
    if (localAudioTrack) { localAudioTrack.stop(); localAudioTrack.close(); localAudioTrack = null; }
    if (localVideoTrack) { localVideoTrack.stop(); localVideoTrack.close(); localVideoTrack = null; }
    if (agoraClient) {
        try { await agoraClient.leave(); } catch (e) { }
    }
    const localBg = document.getElementById('local-video-bg');
    if (localBg) localBg.innerHTML = '';
    const remoteBg = document.getElementById('remote-video-bg');
    if (remoteBg) remoteBg.innerHTML = '';
    
    document.getElementById('remote-video-container').classList.add('bg-hidden');
    document.getElementById('chat-top-bar').style.opacity = '0';
}


document.addEventListener('DOMContentLoaded', () => {
    // Nav Function
    const screens = ["screen-login", "screen-profile-setup", "screen-home", "screen-chat"];
    function switchScreen(activeId) {
        screens.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                if (id === activeId) {
                    el.classList.remove('hidden');
                    el.classList.add('active');
                } else {
                    el.classList.remove('active');
                    el.classList.add('hidden');
                }
            }
        });
    }

    // UI Buttons
    const btnLogin = document.getElementById('btn-login');
    const btnLogout = document.getElementById('btn-logout');
    const btnSaveProfile = document.getElementById('btn-save-profile');
    const btnEditProfile = document.getElementById('btn-edit-profile');
    const btnStartChat = document.getElementById('btn-start-chat');

    // Chat Controls
    const btnCancelMatch = document.getElementById('btn-cancel-match');
    const btnDeviceRetry = document.getElementById('btn-device-retry');
    const btnEndCall = document.getElementById('btn-end-call');
    const btnNext = document.getElementById('btn-next');
    const btnReport = document.getElementById('btn-report');
    const btnMute = document.getElementById('btn-mute');
    const btnSwitchCam = document.getElementById('btn-switch-camera');

    // Overlay Elements
    const overlayState = document.getElementById('overlay-state');
    const stateSpinner = document.getElementById('state-spinner');
    const stateText = document.getElementById('state-text');
    const stateSubtext = document.getElementById('state-subtext');
    const stateIconContainer = document.getElementById('state-icon-container');

    // Display Text references
    const inputName = document.getElementById('input-name');
    const inputLocation = document.getElementById('input-location');
    const homeName = document.getElementById('home-name');
    const homeLocation = document.getElementById('home-location');
    const homeProfileImg = document.getElementById('home-profile-img');
    const remoteUserName = document.getElementById('remote-user-name');
    const remoteUserLocation = document.getElementById('remote-user-location');

    function resetEmptyState() {
        stateSpinner.classList.remove('hidden');
        stateIconContainer.classList.add('hidden');
        btnDeviceRetry.classList.add('hidden');
    }

    // =====================================
    // Inbox & Social Tab Toggles
    // =====================================
    const btnOpenInbox = document.getElementById('btn-open-inbox');
    const btnCloseInbox = document.getElementById('btn-close-inbox');
    const inboxSidebar = document.getElementById('inbox-sidebar');
    const tabBtns = document.querySelectorAll('.inbox-tab');
    const tabPanes = document.querySelectorAll('.tab-pane');
    
    btnOpenInbox.addEventListener('click', () => inboxSidebar.classList.add('active'));
    btnCloseInbox.addEventListener('click', () => inboxSidebar.classList.remove('active'));
    
    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            tabBtns.forEach(b => b.classList.remove('active'));
            tabPanes.forEach(p => p.classList.remove('active'));
            btn.classList.add('active');
            document.getElementById(btn.getAttribute('data-tab')).classList.add('active');
        });
    });

    // Sub: Swipe To Skip Native Bindings
    let swipeStartX = 0;
    const remoteVidContainer = document.getElementById('remote-video-container');
    remoteVidContainer.addEventListener('touchstart', e => { swipeStartX = e.touches[0].clientX; }, {passive:true});
    remoteVidContainer.addEventListener('touchend', e => {
        if((e.changedTouches[0].clientX - swipeStartX) > 70 && currentState === 'connected') {
            btnNext.click();
        }
    }, {passive:true});

    // Sub: Reaction Mappings
    document.querySelectorAll('.reaction-btn').forEach(b => {
        b.addEventListener('click', () => SocialService.sendReaction(b.getAttribute('data-reaction')));
    });

    // Sub: Stay Connected Auto-Next Core
    let stayConnectedMem = null;
    let stayConnectedTimer = null;
    
    function triggerStayConnectedInterceptor(matchIdMem, remoteUserMem) {
        stayConnectedMem = { matchedUserId: remoteUserMem, matchId: matchIdMem };
        const toast = document.getElementById('stay-connected-toast');
        DBService.getUserData(remoteUserMem).then(d => {
            document.getElementById('stay-connected-img').src = d?.profilePhoto || "https://ui-avatars.com/api/?name=User";
            document.getElementById('stay-connected-name').innerText = d?.name || "User";
        });
        toast.classList.remove('hidden');
        toast.classList.add('active');
        let sec = 5;
        document.getElementById('stay-connected-timer').innerText = sec;
        
        if(stayConnectedTimer) clearInterval(stayConnectedTimer);
        stayConnectedTimer = setInterval(() => {
            sec--;
            document.getElementById('stay-connected-timer').innerText = sec;
            if(sec <= 0) closeStayConnected(true);
        }, 1000);
    }
    
    function closeStayConnected(autoNext) {
        if(stayConnectedTimer) { clearInterval(stayConnectedTimer); stayConnectedTimer = null; }
        document.getElementById('stay-connected-toast').classList.remove('active');
        setTimeout(() => document.getElementById('stay-connected-toast').classList.add('hidden'), 500);
        if(autoNext && currentUser) Matchmaking.startMatching();
    }
    
    document.getElementById('btn-stay-skip').addEventListener('click', () => closeStayConnected(true));
    document.getElementById('btn-stay-connect').addEventListener('click', async () => {
        if(stayConnectedMem && currentUser) {
            document.getElementById('btn-stay-connect').innerHTML = '<span class="spinner" style="width:16px;height:16px;"></span>';
            try {
                // Prevent duplicate requests organically
                const exQ = query(collection(db, "connectionRequests"), where("fromUser", "==", currentUser.uid), where("toUser", "==", stayConnectedMem.matchedUserId));
                const snap = await getDocs(exQ);
                if(snap.empty) {
                    const reqRef = await addDoc(collection(db, "connectionRequests"), {
                        fromUser: currentUser.uid,
                        toUser: stayConnectedMem.matchedUserId,
                        status: "pending",
                        createdAt: serverTimestamp()
                    });
                    
                    // Trigger Request Notification
                    await addDoc(collection(db, "notifications"), {
                        userId: stayConnectedMem.matchedUserId,
                        type: "request",
                        title: "New connection request",
                        isRead: false,
                        referenceId: reqRef.id,
                        createdAt: serverTimestamp()
                    });
                }
                showToast("Connection Sent!", "success");
            } catch(e) {}
            document.getElementById('btn-stay-connect').innerText = 'Send Request';
        }
        closeStayConnected(true);
    });

    // =====================================
    // Inbox Persistent Real-Time Service
    // =====================================
    const InboxService = {
        requestsUnsubscribe: null,
        chatsUnsubscribe: null,

        init() {
            if(!currentUser) return;
            this.destroy();
            
            const qReq = query(collection(db, "connectionRequests"), where("toUser", "==", currentUser.uid), where("status", "==", "pending"));
            this.requestsUnsubscribe = onSnapshot(qReq, async (snap) => {
                const badgeReq = document.getElementById('badge-requests');
                badgeReq.innerText = snap.size;
                if(snap.size > 0) badgeReq.classList.add('show'); else badgeReq.classList.remove('show');
                this.updateGlobalBadge();

                const feed = document.getElementById('feed-requests');
                feed.innerHTML = '';
                if(snap.empty) { feed.innerHTML = '<div class="text-secondary text-center mt-6">No pending requests</div>'; return; }
                
                let html = '';
                for(const docInfo of snap.docs) {
                    const req = docInfo.data();
                    const u = await DBService.getUserData(req.fromUser);
                    if(u) {
                        html += `
                        <div class="feed-item">
                            <img src="${u.profilePhoto}">
                            <div class="feed-info">
                                <h4 class="feed-name">${u.name}</h4>
                                <p class="feed-preview">Wants to connect</p>
                            </div>
                            <div style="display:flex; gap:6px;">
                                <button class="btn primary-pill accept-req-btn" data-req="${docInfo.id}" data-uid="${req.fromUser}" style="padding:6px 12px; font-size:12px;">Accept</button>
                                <button class="btn secondary-outlined reject-req-btn" data-req="${docInfo.id}" style="padding:6px 12px; font-size:12px;">Reject</button>
                            </div>
                        </div>`;
                    }
                }
                feed.innerHTML = html;
                
                feed.querySelectorAll('.accept-req-btn').forEach(btn => {
                    btn.onclick = (e) => this.handleRequest(e.currentTarget.getAttribute('data-req'), 'accepted', e.currentTarget.getAttribute('data-uid'));
                });
                feed.querySelectorAll('.reject-req-btn').forEach(btn => {
                    btn.onclick = (e) => this.handleRequest(e.currentTarget.getAttribute('data-req'), 'rejected');
                });
            });

            const qChats = query(collection(db, "connections"), where("users", "array-contains", currentUser.uid));
            this.chatsUnsubscribe = onSnapshot(qChats, async (snap) => {
                const feed = document.getElementById('feed-chats');
                feed.innerHTML = '';
                if(snap.empty) { feed.innerHTML = '<div class="text-secondary text-center mt-6">No active chats. Start matching!</div>'; return; }
                
                let html = '';
                for(const docInfo of snap.docs) {
                    const conn = docInfo.data();
                    const otherUid = conn.users[0] === currentUser.uid ? conn.users[1] : conn.users[0];
                    const u = await DBService.getUserData(otherUid);
                    if(u) {
                        const t = conn.lastMessageTime ? new Date(conn.lastMessageTime.toMillis()).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}) : '';
                        html += `
                        <div class="feed-item open-chat-btn" data-conn="${docInfo.id}" data-name="${u.name}" data-img="${u.profilePhoto}">
                            <img src="${u.profilePhoto}">
                            <div class="feed-info">
                                <h4 class="feed-name">${u.name}</h4>
                                <p class="feed-preview">${conn.lastMessage || 'Connected!'}</p>
                            </div>
                            <span class="feed-time">${t}</span>
                        </div>`;
                    }
                }
                feed.innerHTML = html;
                
                feed.querySelectorAll('.open-chat-btn').forEach(btn => {
                    btn.onclick = (e) => {
                        const tgt = e.currentTarget;
                        this.openPersistentChat(tgt.getAttribute('data-conn'), tgt.getAttribute('data-name'), tgt.getAttribute('data-img'));
                    };
                });
            });
        },
        
        updateGlobalBadge() {
            const reqCnt = parseInt(document.getElementById('badge-requests').innerText) || 0;
            const gb = document.getElementById('global-inbox-badge');
            gb.style.display = reqCnt > 0 ? 'block' : 'none';
        },

        async handleRequest(reqId, status, fromUid=null) {
            try {
                await updateDoc(doc(db, "connectionRequests", reqId), { status });
                if(status === 'accepted' && fromUid) {
                    const connRef = await addDoc(collection(db, "connections"), {
                        users: [currentUser.uid, fromUid],
                        lastMessage: "",
                        lastMessageTime: serverTimestamp(),
                        createdAt: serverTimestamp()
                    });
                    
                    // Trigger Accept Notification
                    await addDoc(collection(db, "notifications"), {
                        userId: fromUid,
                        type: "accept",
                        title: "Your request was accepted",
                        isRead: false,
                        referenceId: connRef.id,
                        createdAt: serverTimestamp()
                    });
                    
                    showToast("Connection accepted!", "success");
                }
            } catch(e) {}
        },
        
        openPersistentChat(connId, name, img) {
            document.getElementById('remote-user-name').innerText = name;
            document.getElementById('remote-user-location').innerText = "Direct Message";
            if(document.getElementById('remote-user-img')) document.getElementById('remote-user-img').src = img;
            
            document.getElementById('chat-top-bar').style.opacity = '1';
            document.getElementById('inline-chat-panel').classList.remove('hidden');
            document.getElementById('inbox-sidebar').classList.remove('active');
            
            initChatListener(connId, true);
        },

        destroy() {
            if(this.requestsUnsubscribe) this.requestsUnsubscribe();
            if(this.chatsUnsubscribe) this.chatsUnsubscribe();
        }
    };
    
    // =====================================
    // Global Notification Service
    // =====================================
    const NotificationService = {
        unsubscribe: null,
        isFirstLoad: true,

        init() {
            if(!currentUser) return;
            this.destroy();
            this.isFirstLoad = true;
            
            // Map Dropdown Toggle
            const btnBell = document.getElementById('btn-notifications');
            const dropdown = document.getElementById('notification-dropdown');
            
            // Remove previous listeners statically
            const newBtnBell = btnBell.cloneNode(true);
            btnBell.parentNode.replaceChild(newBtnBell, btnBell);
            
            newBtnBell.addEventListener('click', (e) => {
                e.stopPropagation();
                dropdown.classList.toggle('hidden');
            });
            
            document.addEventListener('click', (e) => {
                if(!dropdown.contains(e.target) && !newBtnBell.contains(e.target)) {
                    dropdown.classList.add('hidden');
                }
            });
            
            document.getElementById('btn-read-all-notif').addEventListener('click', async (e) => {
                e.stopPropagation();
                try {
                    const unreadQ = query(collection(db, "notifications"), where("userId", "==", currentUser.uid), where("isRead", "==", false));
                    const unreadSnap = await getDocs(unreadQ);
                    unreadSnap.forEach(d => updateDoc(doc(db, "notifications", d.id), {isRead: true}));
                } catch(err){}
            });

            const q = query(collection(db, "notifications"), where("userId", "==", currentUser.uid), orderBy("createdAt", "desc"), limit(20));
            this.unsubscribe = onSnapshot(q, (snap) => {
                const badge = document.getElementById('badge-notifications');
                const list = document.getElementById('notification-list');
                list.innerHTML = '';
                
                let unreadCount = 0;
                
                if(snap.empty) {
                    list.innerHTML = '<div class="text-secondary text-center mt-4 mb-4">You\'re all caught up!</div>';
                    badge.style.display = 'none';
                    return;
                }
                
                let html = '';
                snap.docs.forEach(docInfo => {
                    const data = docInfo.data();
                    if(!data.isRead) unreadCount++;
                    
                    let icon = 'chat';
                    if(data.type === 'request') icon = 'person_add';
                    if(data.type === 'accept') icon = 'handshake';
                    
                    const time = data.createdAt ? new Date(data.createdAt.toMillis()).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}) : '';
                    
                    html += `
                    <div class="notification-item ${!data.isRead ? 'unread' : ''} type-${data.type}" data-id="${docInfo.id}" data-type="${data.type}">
                        <div class="notification-icon-wrapper">
                            <span class="material-symbols-rounded" style="font-size:20px;">${icon}</span>
                        </div>
                        <div class="notification-content">
                            <h5 class="notification-title">${data.title}</h5>
                            <p class="notification-time">${time}</p>
                        </div>
                    </div>`;
                });
                
                list.innerHTML = html;
                
                if(unreadCount > 0) badge.style.display = 'block';
                else badge.style.display = 'none';
                
                // Bind Clicks
                list.querySelectorAll('.notification-item').forEach(item => {
                    item.addEventListener('click', async (e) => {
                        const notifId = item.getAttribute('data-id');
                        const type = item.getAttribute('data-type');
                        
                        try { updateDoc(doc(db, "notifications", notifId), {isRead: true}); } catch(err){}
                        
                        dropdown.classList.add('hidden');
                        document.getElementById('inbox-sidebar').classList.add('active');
                        
                        if(type === 'request') {
                            document.querySelector('.inbox-tab[data-tab="tab-requests"]').click();
                        } else {
                            document.querySelector('.inbox-tab[data-tab="tab-chats"]').click();
                        }
                    });
                });
                
                // Toast Popups natively
                if(!this.isFirstLoad && snap.docChanges().length > 0) {
                    snap.docChanges().forEach(change => {
                        if (change.type === "added" && !change.doc.data().isRead) {
                            showToast(change.doc.data().title, "info");
                            AudioEngine.playMessage();
                        }
                    });
                }
                
                this.isFirstLoad = false;
            });
        },
        
        destroy() {
            if(this.unsubscribe) { this.unsubscribe(); this.unsubscribe = null; }
        }
    };
    
    // =====================================
    // Geolocation & Preferences Setup
    // =====================================
    const inputGender = document.getElementById('input-gender');
    const btnDetectGps = document.getElementById('btn-detect-gps');
    
    btnDetectGps.addEventListener('click', () => {
        if(!navigator.geolocation) return showToast("Geolocator not supported", "error");
        
        btnDetectGps.innerHTML = '<span class="spinner" style="width:16px;height:16px;"></span>';
        navigator.geolocation.getCurrentPosition(async (pos) => {
            const lat = pos.coords.latitude;
            const lon = pos.coords.longitude;
            try {
                const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}`);
                const data = await res.json();
                const city = data.address.city || data.address.town || data.address.village || "";
                const country = data.address.country || "";
                inputLocation.value = (city ? city + ", " : "") + country;
                
                inputLocation.setAttribute('data-lat', lat);
                inputLocation.setAttribute('data-lon', lon);
                inputLocation.setAttribute('data-country', country);
                inputLocation.setAttribute('data-city', city);
                btnDetectGps.innerHTML = '<span class="material-symbols-rounded">my_location</span>';
                showToast("Location detected!", "success");
            } catch(e) {
                btnDetectGps.innerHTML = '<span class="material-symbols-rounded">my_location</span>';
                showToast("Failed to reverse-geocode.", "error");
            }
        }, (err) => {
            btnDetectGps.innerHTML = '<span class="material-symbols-rounded">my_location</span>';
            showToast("GPS permission denied.", "error");
        });
    });

    const btnPreferences = document.getElementById('btn-preferences');
    const prefModal = document.getElementById('preferences-modal');
    const btnClosePref = document.getElementById('btn-close-preferences');
    const btnSavePref = document.getElementById('btn-save-preferences');
    const prefGender = document.getElementById('pref-gender');
    const prefLocation = document.getElementById('pref-location');
    
    btnPreferences.addEventListener('click', async () => {
        const u = await DBService.getUserData(currentUser.uid);
        prefGender.value = u?.preferredGender || 'all';
        prefLocation.value = u?.preferredLocation || 'global';
        prefModal.classList.add('active');
    });
    btnClosePref.addEventListener('click', () => { prefModal.classList.remove('active'); });
    btnSavePref.addEventListener('click', async () => {
        btnSavePref.innerHTML = '<span class="spinner" style="width:16px;height:16px;"></span>';
        await DBService.saveUserProfile(currentUser.uid, {
            preferredGender: prefGender.value,
            preferredLocation: prefLocation.value
        });
        showToast("Preferences updated", "success");
        btnSavePref.innerText = "Update Filters";
        prefModal.classList.remove('active');
    });

    // =====================================
    // Inline Chat Panel Logic & Emojis
    // =====================================
    const btnOpenChat = document.getElementById('btn-open-chat');
    const btnCloseChat = document.getElementById('btn-close-chat');
    const inlineChatPanel = document.getElementById('inline-chat-panel');
    const chatInputText = document.getElementById('chat-input-text');
    const btnSendMessage = document.getElementById('btn-send-message');
    const chatMessagesContainer = document.getElementById('chat-messages-container');
    const btnToggleEmoji = document.getElementById('btn-toggle-emoji');
    const emojiPicker = document.getElementById('emoji-picker');

    let messagesUnsubscribe = null;
    let isFirstLoad = true;

    // Populate Emojis Natively
    const popularEmojis = ["😂","😍","😭","🔥","🙏","❤️","👍","😊","🥺","🥰","✨","🎉","🙌","😎","😘","👏","😁","💪","😅","💯"];
    popularEmojis.forEach(emo => {
        const btn = document.createElement('button');
        btn.className = 'emoji-btn';
        btn.innerText = emo;
        btn.onclick = (e) => {
            e.preventDefault();
            chatInputText.value += emo;
            chatInputText.focus();
        };
        emojiPicker.appendChild(btn);
    });

    btnToggleEmoji.addEventListener('click', (e) => {
        e.stopPropagation();
        emojiPicker.classList.toggle('hidden');
    });

    document.addEventListener('click', (e) => {
        if (!emojiPicker.contains(e.target) && !btnToggleEmoji.contains(e.target)) {
            emojiPicker.classList.add('hidden');
        }
    });

    btnOpenChat.addEventListener('click', () => {
        inlineChatPanel.classList.toggle('hidden');
    });

    const closeChatWindow = () => {
        inlineChatPanel.classList.add('hidden');
        emojiPicker.classList.add('hidden');
    };

    btnCloseChat.addEventListener('click', closeChatWindow);

    let currentChatContextId = null;
    let isPersistentChat = false;

    function initChatListener(contextId, persistent = false) {
        if (messagesUnsubscribe) messagesUnsubscribe();
        chatMessagesContainer.innerHTML = '';
        currentChatContextId = contextId;
        isPersistentChat = persistent;
        isFirstLoad = true;

        const field = persistent ? "connectionId" : "matchId";
        const q = query(collection(db, "messages"), where(field, "==", contextId));

        messagesUnsubscribe = onSnapshot(q, (snapshot) => {
            let msgs = [];
            snapshot.forEach(doc => msgs.push(doc.data()));
            msgs.sort((a, b) => (a.createdAt?.toMillis() || 0) - (b.createdAt?.toMillis() || 0));

            // Compute diff to trigger sound for new remotes
            if(!isFirstLoad && msgs.length > chatMessagesContainer.childElementCount) {
                const latestMsg = msgs[msgs.length - 1];
                if(latestMsg.senderId !== currentUser.uid) {
                    AudioEngine.playMessage();
                }
            }

            chatMessagesContainer.innerHTML = '';
            msgs.forEach(data => {
                const div = document.createElement('div');
                const isMine = data.senderId === currentUser.uid;
                div.className = `msg-bubble ${isMine ? 'msg-sent' : 'msg-received'}`;
                
                const timeStr = data.createdAt ? new Date(data.createdAt.toMillis()).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}) : '';
                
                div.innerHTML = `
                    <div class="msg-text">${data.message}</div>
                    ${timeStr ? `<span class="msg-timestamp">${timeStr}</span>` : ''}
                `;
                chatMessagesContainer.appendChild(div);
            });
            
            chatMessagesContainer.scrollTop = chatMessagesContainer.scrollHeight;
            isFirstLoad = false;
        });
    }

    function stopChatListener() {
        if (messagesUnsubscribe) { messagesUnsubscribe(); messagesUnsubscribe = null; }
        chatMessagesContainer.innerHTML = '';
        closeChatWindow();
    }

    async function sendMessage() {
        const text = chatInputText.value.trim();
        if (!text || !currentChatContextId || !currentUser) return;

        chatInputText.value = '';
        emojiPicker.classList.add('hidden');
        
        try {
            const payload = {
                senderId: currentUser.uid,
                message: text,
                createdAt: serverTimestamp()
            };
            if(isPersistentChat) {
                payload.connectionId = currentChatContextId;
                await updateDoc(doc(db, "connections", currentChatContextId), {
                    lastMessage: text,
                    lastMessageTime: serverTimestamp()
                });
            } else {
                payload.matchId = currentChatContextId;
            }
            await addDoc(collection(db, "messages"), payload);
            
            // Trigger Message Notification
            if(matchedUserId) {
                await addDoc(collection(db, "notifications"), {
                    userId: matchedUserId,
                    type: "message",
                    title: "New message received",
                    isRead: false,
                    referenceId: currentChatContextId,
                    createdAt: serverTimestamp()
                });
            }
        } catch (e) { }
    }

    btnSendMessage.addEventListener('click', sendMessage);
    chatInputText.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') sendMessage();
    });

    // -----------------------
    // Core Auth Logic
    // -----------------------
    onAuthStateChanged(auth, async (user) => {
        if (user) {
            currentUser = user;
            const userData = await DBService.getUserData(user.uid);

            if(userData && userData.isBanned) {
                showToast("Your account has been restricted.", "error");
                await DBService.setOnlineStatus(user.uid, false);
                signOut(auth);
                return;
            }

            if (!userData || !userData.name || !userData.location) {
                if (inputName.value === "") inputName.value = user.displayName || "";
                switchScreen("screen-profile-setup");
            } else if (!userData.hasAcceptedGuidelines) {
                await populateHome(userData);
                document.getElementById('guidelines-modal').classList.add('active');
            } else {
                await populateHome(userData);
                InboxService.init();
                NotificationService.init();
            }
        } else {
            if (currentUser) DBService.setOnlineStatus(currentUser.uid, false);
            currentUser = null;
            InboxService.destroy();
            NotificationService.destroy();
            await Matchmaking.leaveQueueAndMatch();
            switchScreen("screen-login");
        }
    });

    btnLogin.addEventListener('click', async () => {
        AudioEngine.init();
        btnLogin.innerHTML = '<span class="spinner" style="width:20px;height:20px;border-width:2px;border-top-color:#fff;margin-right:8px;"></span> Signing in...';
        try { await signInWithPopup(auth, provider); }
        catch (e) {
            // Catch popup closed
            btnLogin.innerHTML = '<img src="https://www.svgrepo.com/show/475656/google-color.svg" class="btn-icon"><span class="btn-text">Continue with Google</span>';
        }
    });

    btnLogout.addEventListener('click', async () => {
        if (currentUser) await DBService.setOnlineStatus(currentUser.uid, false);
        signOut(auth);
    });

    // -----------------------
    // Profile Management
    // -----------------------
    btnSaveProfile.addEventListener('click', async () => {
        const name = inputName.value.trim();
        const location = inputLocation.value.trim();
        const gender = inputGender.value;
        if (!name || !location) {
            showToast("Name and location are required.", "error"); return;
        }

        btnSaveProfile.innerHTML = '<span class="spinner" style="width:16px;height:16px;"></span> Saving...';

        const lat = inputLocation.getAttribute('data-lat') || null;
        const lon = inputLocation.getAttribute('data-lon') || null;
        const country = inputLocation.getAttribute('data-country') || location;
        const city = inputLocation.getAttribute('data-city') || location;

        const existingData = await DBService.getUserData(currentUser.uid);
        const data = {
            name, location, gender,
            country: typeof country === 'string' ? country : location,
            city: typeof city === 'string' ? city : location,
            latitude: lat ? parseFloat(lat) : null,
            longitude: lon ? parseFloat(lon) : null,
            email: currentUser.email,
            profilePhoto: currentUser.photoURL || "https://ui-avatars.com/api/?name=" + encodeURIComponent(name),
            createdAt: existingData?.createdAt || serverTimestamp(),
            role: existingData?.role || "user",
            preferredGender: existingData?.preferredGender || "all",
            preferredLocation: existingData?.preferredLocation || "global",
            hasAcceptedGuidelines: true,
            isOnline: true
        };

        await DBService.saveUserProfile(currentUser.uid, data);
        await populateHome(data);
        showToast("Profile updated successfully", "success");
        btnSaveProfile.innerText = "Save & Continue";
    });

    btnEditProfile.addEventListener('click', async () => {
        const userData = await DBService.getUserData(currentUser.uid);
        inputName.value = userData?.name || "";
        inputLocation.value = userData?.location || "";
        inputGender.value = userData?.gender || "male";
        switchScreen("screen-profile-setup");
    });
    
    // Community Guidelines Interceptor Bindings
    const checkGuidelines = document.getElementById('check-guidelines');
    const btnAcceptGuidelines = document.getElementById('btn-accept-guidelines');
    if(checkGuidelines && btnAcceptGuidelines) {
        checkGuidelines.addEventListener('change', (e) => {
            btnAcceptGuidelines.disabled = !e.target.checked;
            btnAcceptGuidelines.style.opacity = e.target.checked ? '1' : '0.5';
        });

        btnAcceptGuidelines.addEventListener('click', async () => {
            if(!currentUser) return;
            btnAcceptGuidelines.innerHTML = '<span class="spinner" style="width:16px;height:16px;"></span>';
            try {
                await updateDoc(doc(db, "users", currentUser.uid), { hasAcceptedGuidelines: true });
                document.getElementById('guidelines-modal').classList.remove('active');
                InboxService.init();
                NotificationService.init();
            } catch(e) {}
            btnAcceptGuidelines.innerText = 'Accept & Continue';
        });
    }

    async function populateHome(data) {
        const genderBadge = data.gender === 'male' ? ' ♂' : (data.gender === 'female' ? ' ♀' : '');
        homeName.innerText = data.name + genderBadge;
        
        const count = await DBService.getOnlineCount();
        homeLocation.innerText = data.location + ` • ${count} online currently`;
        
        homeProfileImg.src = data.profilePhoto;
        await DBService.setOnlineStatus(currentUser.uid, true);
        
        // Fetch Admin Media Overrides
        try {
            const q = query(collection(db, "homepageMedia"), where("isActive", "==", true), limit(1));
            const snap = await getDocs(q);
            if(!snap.empty) {
                const mediaData = snap.docs[0].data();
                const mediaUrl = mediaData.mediaUrl;
                const mediaContainer = document.getElementById('home-custom-media-container');
                
                if(mediaData.type === 'video') {
                    mediaContainer.innerHTML = `<video class="bg-media" autoplay loop muted playsinline><source src="${mediaUrl}" type="video/mp4"></video>`;
                } else {
                    mediaContainer.innerHTML = `<img class="bg-media" src="${mediaUrl}" alt="Media">`;
                }
            }
        } catch(e) {}

        switchScreen("screen-home");
    }

    // -----------------------
    // Matchmaking Logic
    // -----------------------
    let currentState = '';
    const funLoadingTexts = [
        "Finding someone cooler than you 😎",
        "Scanning for good vibes...",
        "Hope they’re not awkward 🤞",
        "Loading personality...",
        "Matching you globally 🌍"
    ];
    let funLoadingInterval = null;
    let matchTimerInterval = null;
    let matchDuration = 0;

    function setOverlay(state) {
        currentState = state;
        overlayState.classList.remove('hidden');
        overlayState.className = 'overlay-state';
        btnCancelMatch.classList.add('hidden');
        resetEmptyState();
        if(funLoadingInterval) { clearInterval(funLoadingInterval); funLoadingInterval = null; }

        if (state === 'matching') {
            switchScreen("screen-chat");
            overlayState.classList.add('matching');
            
            let funIdx = 0;
            stateText.innerText = "Finding someone...";
            funLoadingInterval = setInterval(() => {
                stateText.innerText = funLoadingTexts[funIdx % funLoadingTexts.length];
                funIdx++;
            }, 2500);
            
            stateSubtext.innerText = 'This may take a few seconds';
            btnCancelMatch.classList.remove('hidden');
            closeChatWindow();
            showToast("Finding next person...", "info");
        }
        else if (state === 'connecting') {
            overlayState.classList.add('transparent-fade');
            stateText.innerText = 'Connecting...';
            stateSubtext.innerText = '';
        }
        else if (state === 'connected') {
            overlayState.classList.add('hidden');
        }
        else if (state === 'disconnected') {
            overlayState.classList.add('transparent-fade');
            stateSpinner.classList.add('hidden');
            stateText.innerText = 'User left';
            stateSubtext.innerText = 'Connection lost. Analyzing status...';
            AudioEngine.playEnd();
        }
    }

    const Matchmaking = {
        waitTimer: null,
        elapsedSeconds: 0,
        queueUnsubscribe: null,
        incomingMatchUnsubscribe: null,
        lastQueueSnap: null,
        lastReactionTs: 0,

        async startMatching(skipIntercept = false) {
            // Interceptor for "Stay Connected" Flow natively catching auto-next arrays seamlessly
            if(!skipIntercept && currentMatchId && matchedUserId) {
                const memUserId = matchedUserId;
                const memMatchId = currentMatchId;
                await this.leaveQueueAndMatch();
                triggerStayConnectedInterceptor(memMatchId, memUserId);
                return;
            }

            if (!currentUser) return;
            AudioEngine.init();
            
            this.clearTimersAndListeners();
            setOverlay("matching");
            await this.leaveQueueAndMatch();

            try {
                const me = await DBService.getUserData(currentUser.uid);
                
                // Active cleanup guarding multi-nodes natively without UI freezes
                const cleanupQ = query(collection(db, "queue"), where("userId", "==", currentUser.uid));
                const cleanupSnap = await getDocs(cleanupQ);
                cleanupSnap.forEach(d => deleteDoc(doc(db, "queue", d.id)).catch(()=>{}));

                const queueRef = await addDoc(collection(db, "queue"), {
                    userId: currentUser.uid,
                    gender: me?.gender || "male",
                    country: me?.country || "",
                    preferredGender: me?.preferredGender || "all",
                    preferredLocation: me?.preferredLocation || "global",
                    createdAt: serverTimestamp()
                });
                currentQueueDocId = queueRef.id;
            } catch (e) { }

            // Monitor matched collections globally waiting for peer to grab node smoothly
            const incomingQ = query(collection(db, "matches"), where("userB", "==", currentUser.uid), where("status", "==", "active"));
            this.incomingMatchUnsubscribe = onSnapshot(incomingQ, (snap) => {
                if(!snap.empty) {
                    const matchDoc = snap.docs[0];
                    this.clearTimersAndListeners();
                    if(currentQueueDocId) {
                        deleteDoc(doc(db, "queue", currentQueueDocId)).catch(()=>{});
                        currentQueueDocId = null;
                    }
                    this.establishMatch(matchDoc.id, matchDoc.data());
                }
            });

            // Engage Wait Timer driving fallback states
            this.elapsedSeconds = 0;
            this.waitTimer = setInterval(() => {
                this.elapsedSeconds++;
                if(this.elapsedSeconds === 6 && currentState === 'matching') {
                    document.getElementById('state-subtext').innerText = "Broadening search globally to find active links...";
                } else if(this.elapsedSeconds > 15 && currentState === 'matching') {
                    document.getElementById('state-subtext').innerText = "Hold tight, expanding scope completely...";
                }
                
                if(this.elapsedSeconds === 6 || this.elapsedSeconds === 11) {
                    if(this.lastQueueSnap) this.evaluateQueueCandidates(this.lastQueueSnap);
                }
            }, 1000);

            // Active organic socket capturing queue bindings
            const queueListQ = query(collection(db, "queue"), orderBy("createdAt", "asc"));
            this.queueUnsubscribe = onSnapshot(queueListQ, async (snap) => {
                this.lastQueueSnap = snap;
                await this.evaluateQueueCandidates(snap);
            });
        },

        clearTimersAndListeners() {
            if(this.waitTimer) { clearInterval(this.waitTimer); this.waitTimer = null; }
            if(this.queueUnsubscribe) { this.queueUnsubscribe(); this.queueUnsubscribe = null; }
            if(this.incomingMatchUnsubscribe) { this.incomingMatchUnsubscribe(); this.incomingMatchUnsubscribe = null; }
            this.lastQueueSnap = null;
        },

        async evaluateQueueCandidates(snap) {
            if(currentState !== 'matching' || snap.empty || !currentUser) return;
            const me = await DBService.getUserData(currentUser.uid);
            if(!me) return;
            
            const blocked = me.blockedUsers || [];

            let candidates = [];
            snap.forEach(d => {
                const u = d.data();
                if(u.userId !== currentUser.uid && !blocked.includes(u.userId)) { candidates.push({id: d.id, data: u}); }
            });

            let match = null;

            for(const c of candidates) {
                const tier1 = this.elapsedSeconds <= 5;
                const tier2 = this.elapsedSeconds > 5 && this.elapsedSeconds <= 10;
                // tier3 is > 10 (Global)

                let matchGender = true; let matchLoc = true;
                let remoteWantsMeGender = true; let remoteWantsMeLoc = true;

                if(tier1 || tier2) {
                    matchGender = me.preferredGender === "all" || c.data.gender === me.preferredGender;
                    remoteWantsMeGender = !c.data.preferredGender || c.data.preferredGender === "all" || c.data.preferredGender === me.gender;
                }
                if(tier1) {
                    matchLoc = me.preferredLocation === "global" || c.data.country === me.country;
                    remoteWantsMeLoc = !c.data.preferredLocation || c.data.preferredLocation === "global" || c.data.country === me.country;
                }

                if(matchGender && matchLoc && remoteWantsMeGender && remoteWantsMeLoc) {
                    match = c;
                    break;
                }
            }

            if(match) {
                this.clearTimersAndListeners();

                let matchRef;
                try {
                    matchRef = await addDoc(collection(db, "matches"), {
                        userA: currentUser.uid,
                        userB: match.data.userId,
                        status: "active",
                        createdAt: serverTimestamp()
                    });
                } catch (e) { return; }

                if (currentQueueDocId) {
                    try { await deleteDoc(doc(db, "queue", currentQueueDocId)); } catch (e) { }
                    currentQueueDocId = null;
                }
                try { await deleteDoc(doc(db, "queue", match.id)); } catch (e) { }

                this.establishMatch(matchRef.id, { userA: currentUser.uid, userB: match.data.userId });
            }
        },

        async establishMatch(matchId, matchData) {
            this.clearTimersAndListeners();
            if (currentQueueDocId) {
                try { await deleteDoc(doc(db, "queue", currentQueueDocId)); } catch (e) { }
                currentQueueDocId = null;
            }
            currentMatchId = matchId;
            matchedUserId = matchData.userA === currentUser.uid ? matchData.userB : matchData.userA;

            currentMatchDocUnsubscribe = onSnapshot(doc(db, "matches", currentMatchId), (snap) => {
                if (!snap.exists() || snap.data().status === "ended") {
                    this.handleRemoteDisconnect();
                } else {
                    const d = snap.data();
                    if(d.latestReaction && d.latestReaction.ts > this.lastReactionTs) {
                        if(d.latestReaction.uid !== currentUser.uid) { SocialService.renderReaction(d.latestReaction.emoji); }
                        this.lastReactionTs = d.latestReaction.ts;
                    }
                }
            });

            setOverlay('connecting');
            const remoteData = await DBService.getUserData(matchedUserId);
            remoteUserName.innerText = remoteData?.name || "Anonymous";
            remoteUserLocation.innerText = remoteData?.location || "Unknown Location";
            
            matchDuration = 0;
            if(matchTimerInterval) clearInterval(matchTimerInterval);
            matchTimerInterval = setInterval(() => {
                matchDuration++;
                const m = String(Math.floor(matchDuration/60)).padStart(2, '0');
                const s = String(matchDuration%60).padStart(2, '0');
                document.getElementById('match-timer-display').innerText = `${m}:${s}`;
            }, 1000);

            try {
                await joinAgoraChannel(currentMatchId);
                AudioEngine.playMatch();
                showToast("Connection established", "success");
            } catch (e) {
                this.handleRemoteDisconnect();
                return;
            }

            setTimeout(() => {
                if (currentState !== 'disconnected') {
                    setOverlay('connected');
                    initChatListener(currentMatchId);
                    ModerationService.startAutoSnapshots();
                }
            }, 1000);
        },

    async handleRemoteDisconnect() {
        if (currentMatchDocUnsubscribe) { currentMatchDocUnsubscribe(); currentMatchDocUnsubscribe = null; }
        this.clearTimersAndListeners();
        ModerationService.stopAutoSnapshots();
        if (matchTimerInterval) clearInterval(matchTimerInterval);

        const memMatchId = currentMatchId;
        const memUserId = matchedUserId;

        currentMatchId = null;
        matchedUserId = null;

        stopChatListener();
        await leaveAgoraChannel();

        if (currentState !== "disconnected") {
            setOverlay('disconnected');
            setTimeout(() => {
                triggerStayConnectedInterceptor(memMatchId, memUserId);
            }, 1000);
        }
    },

    async leaveQueueAndMatch() {
        this.clearTimersAndListeners();
        if (currentMatchDocUnsubscribe) { currentMatchDocUnsubscribe(); currentMatchDocUnsubscribe = null; }
        ModerationService.stopAutoSnapshots();
        if(matchTimerInterval) clearInterval(matchTimerInterval);

        stopChatListener();
        await leaveAgoraChannel();

        if (currentMatchId) {
            try { await updateDoc(doc(db, "matches", currentMatchId), { status: "ended" }); } catch (e) { }
        }
        if (currentQueueDocId) {
            try { await deleteDoc(doc(db, "queue", currentQueueDocId)); } catch (e) { }
        }
        currentMatchId = null;
        matchedUserId = null;
        currentQueueDocId = null;
    }
};

    // Global Cleanup Listeners securely removing orphaned DB maps
    window.addEventListener('beforeunload', () => {
        if(currentQueueDocId) deleteDoc(doc(db, "queue", currentQueueDocId)).catch(()=>{});
        if(currentMatchId) updateDoc(doc(db, "matches", currentMatchId), { status: "ended" }).catch(()=>{});
        if(currentUser) DBService.setOnlineStatus(currentUser.uid, false).catch(()=>{});
    });

    // Chat Action Buttons
    btnStartChat.addEventListener('click', () => { btnStartChat.disabled = true; Matchmaking.startMatching(); setTimeout(()=>btnStartChat.disabled=false, 2000); });

    btnCancelMatch.addEventListener('click', async () => {
        await Matchmaking.leaveQueueAndMatch();
        overlayState.classList.add('hidden');
        switchScreen("screen-home");
    });
    
    btnDeviceRetry.addEventListener('click', () => Matchmaking.startMatching());

    btnEndCall.addEventListener('click', async () => {
        AudioEngine.playEnd();
        await Matchmaking.leaveQueueAndMatch();
        overlayState.classList.add('hidden');
        switchScreen("screen-home");
    });

    btnNext.addEventListener('click', () => {
        btnNext.disabled = true;
        AudioEngine.playEnd();
        Matchmaking.startMatching();
        setTimeout(()=>btnNext.disabled=false, 2000);
    });
    
    const btnBlock = document.getElementById('btn-block');
    if(btnBlock) {
        btnBlock.addEventListener('click', async () => {
            if (matchedUserId) {
                btnBlock.disabled = true;
                showToast("Blocking user permanently...", "info");
                await DBService.blockUser(matchedUserId);
                showToast("User blocked successfully", "success");
                AudioEngine.playEnd();
                Matchmaking.startMatching();
                btnBlock.disabled = false;
            }
        });
    }

    btnReport.addEventListener('click', async () => {
        const reason = prompt("Reason for reporting this user?");
        if (reason) {
            showToast("Capturing snapshot and sending report...", "info");
            
            const capturedMatchId = currentMatchId;
            const capturedUserId = matchedUserId;
            const capturedReason = reason.trim();
            const capturedCurrentUserUid = currentUser.uid;
            
            const base64 = await ModerationService.captureFrame();
            
            if(base64 && capturedMatchId && capturedUserId) {
                ModerationService.uploadSnapshot(base64, capturedMatchId, "manual").then(async (url) => {
                    if(url) {
                        try {
                            await addDoc(collection(db, "sessionSnapshots"), {
                                matchId: capturedMatchId,
                                userId: capturedUserId,
                                imageUrl: url,
                                type: "manual",
                                createdAt: serverTimestamp()
                            });
                            await addDoc(collection(db, "reports"), {
                                reportedUserId: capturedUserId,
                                reportedBy: capturedCurrentUserUid,
                                reason: capturedReason,
                                snapshotUrl: url,
                                createdAt: serverTimestamp()
                            });
                        } catch(e){}
                    }
                });
            } else {
                await DBService.reportUser(capturedReason);
            }

            showToast("User securely reported", "success");
            AudioEngine.playEnd();
            Matchmaking.startMatching();
        }
    });

    let isMuted = false;
    btnMute.addEventListener('click', () => {
        isMuted = !isMuted;
        btnMute.innerHTML = `<span class="material-symbols-rounded">${isMuted ? 'mic_off' : 'mic'}</span>`;
        if (isMuted) btnMute.style.background = 'rgba(255, 77, 79, 0.2)';
        else btnMute.style.background = 'rgba(255,255,255,0.15)';

        if (localAudioTrack) {
            localAudioTrack.setMuted(isMuted);
        }
    });

    // Device camera switching explicitly natively
    const localVideoBg = document.getElementById('local-video-bg');
    let isFlipped = true;
    btnSwitchCam.addEventListener('click', () => {
        isFlipped = !isFlipped;
        localVideoBg.style.transform = isFlipped ? 'scaleX(-1)' : 'scaleX(1)';
    });

    window.addEventListener('beforeunload', () => {
        if (currentUser) DBService.setOnlineStatus(currentUser.uid, false);
        Matchmaking.leaveQueueAndMatch();
    });

    // Sub-draggable helper
    const selfVideo = document.getElementById('self-video');
    const dragHandle = document.getElementById('drag-handle');
    let isDragging = false, startX, startY, initLeft, initTop;

    const dragStart = (e) => {
        if (e.target !== dragHandle && !dragHandle.contains(e.target)) return;
        isDragging = true;
        const rect = selfVideo.getBoundingClientRect();
        selfVideo.style.right = 'auto'; selfVideo.style.left = rect.left + 'px'; selfVideo.style.top = rect.top + 'px';
        initLeft = rect.left; initTop = rect.top;
        startX = e.type === 'touchstart' ? e.touches[0].clientX : e.clientX;
        startY = e.type === 'touchstart' ? e.touches[0].clientY : e.clientY;
    };
    const drag = (e) => {
        if (!isDragging) return; e.preventDefault();
        const clientX = e.type === 'touchmove' ? e.touches[0].clientX : e.clientX;
        const clientY = e.type === 'touchmove' ? e.touches[0].clientY : e.clientY;
        let newX = initLeft + (clientX - startX);
        let newY = initTop + (clientY - startY);
        selfVideo.style.left = newX + 'px'; selfVideo.style.top = newY + 'px';
    };
    const dragEnd = () => isDragging = false;

    dragHandle.addEventListener('mousedown', dragStart); document.addEventListener('mousemove', drag); document.addEventListener('mouseup', dragEnd);
    dragHandle.addEventListener('touchstart', dragStart, { passive: false }); document.addEventListener('touchmove', drag, { passive: false }); document.addEventListener('touchend', dragEnd);
});
