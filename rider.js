import { initializeApp } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-app.js";
import { getFirestore, collection, getDocs, doc, query, where, updateDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";

// POD images: Cloudinary free tier (no Firebase Storage / no Blaze billing needed).
// Cloud name: Dashboard (top) or Settings.
// Preset: Settings → Upload → Upload presets → "Add upload preset"
//   • Preset name: anything you like, e.g. rider_pod_unsigned
//   • Signing mode: Unsigned  ← required for browser uploads (do NOT use ml_default; it is signed)
//   • Save, then put that preset name below (not ml_default).
const CLOUDINARY_CLOUD_NAME    = "dnr4modh8";
const CLOUDINARY_UPLOAD_PRESET = "rider_pod"; // change to YOUR new Unsigned preset name

function cloudinaryPresetInvalidReason() {
    const p = (CLOUDINARY_UPLOAD_PRESET || "").trim().toLowerCase();
    if (p === "ml_default")
        return 'Preset "ml_default" is signed only. Create a new preset (Settings → Upload → Upload presets → Add) with Signing mode = Unsigned, then set CLOUDINARY_UPLOAD_PRESET to that new name.';
    return null;
}

function cloudinaryReady() {
    const n = (CLOUDINARY_CLOUD_NAME || "").trim();
    const p = (CLOUDINARY_UPLOAD_PRESET || "").trim();
    if (!n || !p) return false;
    if (/your[_\s-]*cloud/i.test(n) || /your[_\s-]*upload/i.test(p)) return false;
    if (cloudinaryPresetInvalidReason()) return false;
    return true;
}

function parseCloudinaryError(status, errText) {
    try {
        const j = JSON.parse(errText);
        const m = j.error && j.error.message;
        if (m) return m;
    } catch (_) {}
    return errText ? errText.slice(0, 200) : `HTTP ${status}`;
}

async function uploadToCloudinary(file, jobId, dropIdx) {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);
    formData.append("folder", "pods");
    formData.append("public_id", `job_${jobId}_drop_${dropIdx + 1}_${Date.now()}`);

    const res = await fetch(
        `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
        { method: "POST", body: formData }
    );
    const errText = await res.text().catch(() => "");
    if (!res.ok) {
        const msg = parseCloudinaryError(res.status, errText);
        let hint = "";
        if (/whitelist|unsigned/i.test(msg))
            hint =
                " Fix: Cloudinary → Settings → Upload → Upload presets → add a NEW preset with Signing mode = Unsigned (do not use ml_default).";
        throw new Error(`${msg}${hint}`);
    }
    const data = JSON.parse(errText);
    return data.secure_url;
}

const firebaseConfig = {
    apiKey: "AIzaSyDo2bus1QcjfbcxKxqCKF30wuDQzev9vQs",
    authDomain: "isabels-logistic.firebaseapp.com",
    projectId: "isabels-logistic",
    storageBucket: "isabels-logistic.firebasestorage.app",
    messagingSenderId: "294122245401",
    appId: "1:294122245401:web:e5afd6620e39f51c51c988",
    measurementId: "G-0LXCC0RQDD"
};

const app = initializeApp(firebaseConfig);
const db  = getFirestore(app);

// ── State ─────────────────────────────────────────────────────────────────────
let currentRider     = JSON.parse(localStorage.getItem('isabel_rider_obj') || 'null');
let currentTab       = 'pending';
let jobsData         = [];
let activeJob        = null;
let activePodDropIdx = null;
let jobsRealtimeUnsub = null;
let jobsListenerPrimed = false;

function stopJobsRealtimeListener() {
    if (jobsRealtimeUnsub) {
        jobsRealtimeUnsub();
        jobsRealtimeUnsub = null;
    }
    jobsListenerPrimed = false;
}

function startJobsRealtimeListener() {
    stopJobsRealtimeListener();
    if (!currentRider) return;
    const q = query(collection(db, "history"), where("rider", "==", currentRider.name));
    jobsRealtimeUnsub = onSnapshot(
        q,
        (snapshot) => {
            if (!jobsListenerPrimed) {
                jobsListenerPrimed = true;
                return;
            }
            snapshot.docChanges().forEach((change) => {
                if (change.type !== "added") return;
                const d = change.doc.data();
                notifyNewJobAssignment(d, change.doc.id);
                loadJobs({ silent: true }).catch(() => {});
            });
        },
        (err) => console.error("Jobs realtime listener:", err)
    );
}

function notifyNewJobAssignment(data, firestoreId) {
    if (typeof navigator !== "undefined" && navigator.vibrate) {
        try {
            navigator.vibrate([100, 50, 100]);
        } catch (_) {}
    }
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const drops = data.dropsCount ?? 0;
    const body = `Job #${data.id} · ${drops} stop(s) · ${data.total || "—"}`;
    try {
        new Notification("New order — Isabel's PH", {
            body,
            tag: `isabel-job-${firestoreId}`,
            renotify: true,
        });
    } catch (e) {
        console.warn("Notification failed:", e);
    }
}

function updateNotifyButtonUI() {
    const btn = document.getElementById("notifyToggleBtn");
    if (!btn) return;
    if (!("Notification" in window)) {
        btn.style.display = "none";
        return;
    }
    btn.style.display = "";
    btn.classList.toggle("notify-on", Notification.permission === "granted");
}

// ── Utils ─────────────────────────────────────────────────────────────────────
const showLoader   = () => document.getElementById('loadingOverlay').classList.remove('hidden');
const hideLoader   = () => document.getElementById('loadingOverlay').classList.add('hidden');
const switchScreen = (id) => {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById(id).classList.add('active');
};

// ── Init ──────────────────────────────────────────────────────────────────────
window.onload = async () => {
    if (currentRider) {
        document.getElementById('welcomeRiderName').innerText = `Hello, ${currentRider.name}`;
        switchScreen('dashboardScreen');
        updateNotifyButtonUI();
        await loadJobs();
        startJobsRealtimeListener();
    } else {
        switchScreen('loginScreen');
    }
};

// ── LOGIN ─────────────────────────────────────────────────────────────────────
document.getElementById('loginBtn').onclick = async () => {
    const username = document.getElementById('loginUsername').value.trim().toLowerCase();
    const password = document.getElementById('loginPassword').value.trim();
    if (!username) return alert("Enter your username.");
    if (!password) return alert("Enter your password.");
    showLoader();
    try {
        const snap  = await getDocs(collection(db, "riders"));
        const match = snap.docs.find(d => {
            const r = d.data();
            return (r.username || '').toLowerCase() === username && r.password === password;
        });
        if (!match) { hideLoader(); return alert("Incorrect username or password. Please check with Admin."); }
        const riderData = { id: match.id, ...match.data() };
        currentRider = riderData;
        localStorage.setItem('isabel_rider_obj', JSON.stringify(riderData));
        document.getElementById('welcomeRiderName').innerText = `Hello, ${riderData.name}`;
        switchScreen('dashboardScreen');
        updateNotifyButtonUI();
        await loadJobs();
        startJobsRealtimeListener();
    } catch (e) { console.error(e); alert("Login failed. Check your connection."); }
    hideLoader();
};

document.getElementById('logoutBtn').onclick = () => {
    if (confirm("Logout?")) {
        stopJobsRealtimeListener();
        localStorage.removeItem('isabel_rider_obj');
        currentRider = null;
        document.getElementById('loginUsername').value = '';
        document.getElementById('loginPassword').value = '';
        switchScreen('loginScreen');
    }
};

document.getElementById('notifyToggleBtn').onclick = async () => {
    if (!("Notification" in window)) {
        return alert("This browser does not support notifications.");
    }
    if (Notification.permission === "granted") {
        return alert(
            "Job alerts are on. You get a ping when dispatch assigns a new order to you.\n\n" +
                "Tip: On mobile, leave this page open in a tab or add the site to your Home screen for more reliable alerts."
        );
    }
    if (Notification.permission === "denied") {
        return alert(
            "Notifications are blocked for this site. Open the browser menu → Site settings (or App info) and allow notifications."
        );
    }
    const p = await Notification.requestPermission();
    updateNotifyButtonUI();
    if (p === "granted") {
        try {
            new Notification("Isabel's PH", { body: "Job alerts are on. New orders will show here." });
        } catch (_) {}
    }
};

// ── AVAILABILITY ──────────────────────────────────────────────────────────────
document.getElementById('availabilityBtn').onclick = () => {
    const isActive = currentRider.status === 'Active';
    document.getElementById('availStatusText').innerText = isActive
        ? "You are currently ONLINE. Set yourself as unavailable?"
        : "You are currently OFFLINE. Go back online?";
    document.getElementById('unavailableReasonGroup').style.display = isActive ? 'block' : 'none';
    document.getElementById('unavailableReason').value = '';
    document.getElementById('availabilityModal').classList.add('active');
};
document.getElementById('cancelAvailBtn').onclick = () => document.getElementById('availabilityModal').classList.remove('active');
document.getElementById('confirmAvailBtn').onclick = async () => {
    const isActive  = currentRider.status === 'Active';
    const newStatus = isActive ? 'Offline' : 'Active';
    const reason    = isActive ? document.getElementById('unavailableReason').value.trim() : '';
    showLoader();
    try {
        await updateDoc(doc(db, "riders", currentRider.id), { status: newStatus, unavailableReason: reason });
        currentRider.status = newStatus;
        currentRider.unavailableReason = reason;
        localStorage.setItem('isabel_rider_obj', JSON.stringify(currentRider));
        updateAvailabilityUI();
    } catch (e) { alert("Failed to update status. Check connection."); }
    document.getElementById('availabilityModal').classList.remove('active');
    hideLoader();
};

function updateAvailabilityUI() {
    const isActive = currentRider.status === 'Active';
    const btn      = document.getElementById('availabilityBtn');
    const badge    = document.getElementById('statusBadge');
    btn.innerHTML  = isActive ? '<i class="fas fa-toggle-on"></i> Online' : '<i class="fas fa-toggle-off"></i> Offline';
    btn.className  = `avail-btn ${isActive ? 'avail-online' : 'avail-offline'}`;
    badge.innerHTML = isActive ? '<i class="fas fa-circle"></i> Online' : '<i class="fas fa-circle"></i> Offline';
    badge.className = `status-badge ${isActive ? 'active' : 'offline'}`;
}

// ── TABS ──────────────────────────────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(tab => {
    tab.onclick = (e) => {
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        e.target.classList.add('active');
        currentTab = e.target.dataset.tab;
        renderJobs();
    };
});

// ── LOAD JOBS ─────────────────────────────────────────────────────────────────
/** @param {{ silent?: boolean }} [opts] silent=true skips full-screen loader (e.g. realtime refresh) */
async function loadJobs(opts = {}) {
    const silent = opts.silent === true;
    if (!silent) showLoader();
    try {
        const rSnap = await getDocs(collection(db, "riders"));
        const fresh = rSnap.docs.find(d => d.id === currentRider.id);
        if (fresh) { currentRider = { id: fresh.id, ...fresh.data() }; localStorage.setItem('isabel_rider_obj', JSON.stringify(currentRider)); }
        updateAvailabilityUI();
    } catch (_) {}
    try {
        const q    = query(collection(db, "history"), where("rider", "==", currentRider.name));
        const snap = await getDocs(q);
        jobsData   = snap.docs.map(d => ({
            dbId: d.id, ...d.data(),
            status:         d.data().status         || 'Pending',
            completedDrops: d.data().completedDrops || [],
            dropDetails:    d.data().dropDetails    || [],
            podImages:      d.data().podImages       || []
        }));
        jobsData.sort((a, b) => new Date(b.date + ' ' + b.time) - new Date(a.date + ' ' + a.time));
        renderJobs();
    } catch (e) { console.error("Error loading jobs:", e); }
    if (!silent) hideLoader();
}

// ── RENDER JOBS ───────────────────────────────────────────────────────────────
function renderJobs() {
    const container = document.getElementById('jobsList');
    container.innerHTML = '';
    const filtered = jobsData.filter(j => currentTab === 'completed' ? j.status === 'Completed' : j.status !== 'Completed');
    if (!filtered.length) {
        container.innerHTML = `<div class="empty-state"><i class="fas fa-box-open"></i><h3>No ${currentTab} jobs</h3><p>You're all caught up!</p></div>`;
        return;
    }
    filtered.forEach(job => {
        const drops     = job.addresses.split(' -> ');
        const statusMap = {
            'Pending':     { cls: 'js-pending',    label: '📦 Deployed'   },
            'In Progress': { cls: 'js-inprogress', label: '🏍 On Process' },
            'Completed':   { cls: 'js-completed',  label: '✅ Delivered'  }
        };
        const s    = statusMap[job.status] || statusMap['Pending'];
        const card = document.createElement('div');
        card.className = 'job-card';
        card.innerHTML = `
            <div class="job-card-header">
                <span class="job-id">#${job.id}</span>
                <span class="job-fare">${job.total}</span>
            </div>
            <div class="job-details">
                <span><i class="fas fa-map-marker-alt"></i> ${job.dropsCount} Drops</span>
                <span><i class="fas fa-clock"></i> ${job.time || 'N/A'}</span>
                <span><i class="fas fa-calendar"></i> ${job.date || ''}</span>
            </div>
            <div class="job-status-row">
                <span class="job-status-badge ${s.cls}">${s.label}</span>
                <span class="job-progress">${job.completedDrops.length}/${job.dropsCount} drops done</span>
            </div>
            <div class="job-address-preview"><strong>Last Stop:</strong> ${drops[drops.length - 1]}</div>`;
        card.onclick = () => openJobDetails(job);
        container.appendChild(card);
    });
}

// ── JOB DETAILS ───────────────────────────────────────────────────────────────
document.getElementById('backToDashBtn').onclick = () => { activeJob = null; switchScreen('dashboardScreen'); loadJobs(); };

function openJobDetails(job) {
    activeJob = job;
    const drops       = job.addresses.split(' -> ');
    const dropDetails = job.dropDetails || [];
    const origin      = job.pickupAddress || "32C Venus Street, Tandang Sora, Quezon City";

    document.getElementById('detailJobId').innerText   = `Job #${job.id}`;
    document.getElementById('detailJobFare').innerText = job.total;
    document.getElementById('detailJobMeta').innerHTML = `
        <span><i class="fas fa-calendar"></i> ${job.date}</span>
        <span><i class="fas fa-clock"></i> ${job.time || 'N/A'}</span>
        <span><i class="fas fa-tag"></i> ${job.shift} Shift</span>`;

    const timeline = document.getElementById('timelineList');
    timeline.innerHTML = '';

    timeline.innerHTML += `
        <div class="timeline-item">
            <div class="timeline-icon pickup"><i class="fas fa-store"></i></div>
            <div class="timeline-content">
                <small>PICKUP — HQ</small>
                <p>${origin}</p>
                <a class="nav-link-btn" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(origin)}" target="_blank">
                    <i class="fas fa-location-arrow"></i> Navigate Here
                </a>
            </div>
        </div>`;

    drops.forEach((addr, idx) => {
        const isDone    = job.completedDrops.includes(idx);
        const dd        = dropDetails[idx] || {};
        const hasPod    = !!(job.podImages || [])[idx];
        const isJobDone = job.status === 'Completed';
        let actionHTML  = '';

        if (!isJobDone) {
            if (!isDone) {
                actionHTML = `
                    <div class="drop-actions">
                        <a class="nav-link-btn" href="https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(addr)}" target="_blank">
                            <i class="fas fa-location-arrow"></i> Navigate
                        </a>
                        <button class="complete-drop-btn" data-idx="${idx}">
                            <i class="fas fa-check"></i> Mark Delivered
                        </button>
                    </div>`;
            } else if (!hasPod) {
                actionHTML = `
                    <div class="drop-actions">
                        <button class="upload-pod-btn done-style" data-idx="${idx}">
                            <i class="fas fa-camera"></i> Upload POD Photo
                        </button>
                    </div>`;
            } else {
                actionHTML = `<p class="pod-done-note"><i class="fas fa-check-circle"></i> POD Submitted</p>`;
            }
        } else {
            actionHTML = `<p class="delivered-note"><i class="fas fa-check-circle"></i> Delivered</p>`;
        }

        timeline.innerHTML += `
            <div class="timeline-item">
                <div class="timeline-icon ${isDone ? 'completed' : 'drop'}">
                    <i class="fas ${isDone ? 'fa-check' : 'fa-map-marker-alt'}"></i>
                </div>
                <div class="timeline-content">
                    <small>DROP ${idx + 1}${isDone ? ' — <span style="color:var(--success)">Delivered</span>' : ''}</small>
                    <p>${addr}</p>
                    ${dd.customerName ? `<p class="drop-detail"><i class="fas fa-user"></i> ${dd.customerName}</p>` : ''}
                    ${dd.contact      ? `<p class="drop-detail"><i class="fas fa-phone"></i> ${dd.contact}</p>` : ''}
                    ${dd.notes        ? `<p class="drop-detail"><i class="fas fa-sticky-note"></i> ${dd.notes}</p>` : ''}
                    ${actionHTML}
                </div>
            </div>`;
    });

    timeline.querySelectorAll('.complete-drop-btn').forEach(btn => {
        btn.onclick = async (e) => { await markDropComplete(parseInt(e.currentTarget.dataset.idx), e.currentTarget); };
    });
    timeline.querySelectorAll('.upload-pod-btn').forEach(btn => {
        btn.onclick = (e) => { activePodDropIdx = parseInt(e.currentTarget.dataset.idx); showSinglePODModal(activePodDropIdx); };
    });

    switchScreen('jobDetailsScreen');
}

document.getElementById('openMapBtn').onclick = () => {
    if (!activeJob) return;
    const drops  = activeJob.addresses.split(' -> ');
    const origin = activeJob.pickupAddress || "32C Venus Street, Tandang Sora, Quezon City";
    const dest   = drops[drops.length - 1];
    let url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(dest)}`;
    if (drops.length > 1) url += `&waypoints=${encodeURIComponent(drops.slice(0, -1).join('|'))}`;
    window.open(url, '_blank');
};

// ── MARK DROP COMPLETE ────────────────────────────────────────────────────────
async function markDropComplete(idx) {
    if (!confirm(`Confirm drop ${idx + 1} is delivered?`)) return;
    showLoader();
    try {
        activeJob.completedDrops.push(idx);
        await updateDoc(doc(db, "history", activeJob.dbId), { completedDrops: activeJob.completedDrops, status: 'In Progress' });
        activeJob.status = 'In Progress';
        openJobDetails(activeJob);
    } catch (e) { alert("Error saving. Check connection."); }
    hideLoader();
}

// ── POD MODAL ─────────────────────────────────────────────────────────────────
function showSinglePODModal(dropIdx) {
    const drops = activeJob.addresses.split(' -> ');
    document.getElementById('podDropLabel').innerText = `Drop ${dropIdx + 1}: ${drops[dropIdx]}`;
    const fileInput = document.getElementById('singlePodFile');
    fileInput.value = '';
    const preview   = document.getElementById('podPreviewImg');
    preview.src = ''; preview.style.display = 'none';
    document.getElementById('podCameraLabel').style.display = 'flex';
    fileInput.onchange = (e) => {
        if (e.target.files.length > 0) {
            preview.src = URL.createObjectURL(e.target.files[0]);
            preview.style.display = 'block';
            document.getElementById('podCameraLabel').style.display = 'none';
        }
    };
    document.getElementById('singlePodModal').classList.add('active');
}

document.getElementById('cancelSinglePodBtn').onclick = () => {
    document.getElementById('singlePodModal').classList.remove('active');
    activePodDropIdx = null;
};

// ── SUBMIT POD (Cloudinary → URL saved in Firestore) ─────────────────────────
document.getElementById('submitSinglePodBtn').onclick = async () => {
    const fileInput = document.getElementById('singlePodFile');
    if (!fileInput.files.length) return alert("Please capture or select a photo first.");
    if (!cloudinaryReady()) {
        const specific = cloudinaryPresetInvalidReason();
        return alert(
            (specific ? specific + "\n\n" : "Photo upload is not set up yet.\n\n") +
                "Steps:\n" +
                "1) Cloudinary Dashboard → Settings (gear) → Upload → Upload presets.\n" +
                "2) Add upload preset → Signing mode: Unsigned → name it e.g. rider_pod → Save.\n" +
                "3) Put that exact preset name in rider.js as CLOUDINARY_UPLOAD_PRESET.\n\n" +
                "Do not use ml_default for rider uploads (it is not an unsigned preset)."
        );
    }

    showLoader();
    try {
        const url = await uploadToCloudinary(fileInput.files[0], activeJob.id, activePodDropIdx);
        const podImages = activeJob.podImages || Array(activeJob.dropsCount).fill(null);
        podImages[activePodDropIdx] = url;
        activeJob.podImages = podImages;

        const allPodsIn = activeJob.completedDrops.length === activeJob.dropsCount &&
                          podImages.filter(Boolean).length === activeJob.dropsCount;

        const update = { podImages };
        if (allPodsIn) { update.status = 'Completed'; update.completedAt = new Date().toLocaleString(); }

        await updateDoc(doc(db, "history", activeJob.dbId), update);

        document.getElementById('singlePodModal').classList.remove('active');

        if (allPodsIn) {
            activeJob.status = 'Completed';
            alert("All PODs submitted! Job marked as Completed. 🎉");
            switchScreen('dashboardScreen');
            loadJobs();
        } else {
            alert(`POD for Drop ${activePodDropIdx + 1} uploaded!`);
            openJobDetails(activeJob);
        }
    } catch (e) {
        console.error(e);
        const msg = (e && e.message) || String(e);
        alert(
            "Upload failed. Check: Cloudinary cloud name & preset in rider.js, preset must be Unsigned, and your internet.\n\n" +
                msg
        );
    }
    hideLoader();
};
