/* ═══════════════════════════════════════════════════
   KARASA DELIVERY — APP LOGIC v2
   ═══════════════════════════════════════════════════ */

// ── STATE ───────────────────────────────────────────────────────
let map = null;
let directionsRenderer = null;
let markers = [];      // route markers (shown after Calculate)
let liveMarkers = {};  // live preview markers: { pickup, stop_0, stop_1, ... }
let stops = [];
let editingStopIndex = -1;
let isDarkMap = false;   // day mode by default

let rates = { baseFare: 60, perKm: 15, perDrop: 20, freeKm: 3 };

// ── RATES ───────────────────────────────────────────────────────
function loadRates() {
  const saved = localStorage.getItem('karasa_rates');
  if (saved) { try { rates = JSON.parse(saved); } catch(e) {} }
  document.getElementById('rateBase').value   = rates.baseFare;
  document.getElementById('ratePerKm').value  = rates.perKm;
  document.getElementById('ratePerDrop').value= rates.perDrop;
  document.getElementById('rateFreeKm').value = rates.freeKm;
}

function saveRates() {
  rates.baseFare = parseFloat(document.getElementById('rateBase').value) || 0;
  rates.perKm    = parseFloat(document.getElementById('ratePerKm').value) || 0;
  rates.perDrop  = parseFloat(document.getElementById('ratePerDrop').value) || 0;
  rates.freeKm   = parseFloat(document.getElementById('rateFreeKm').value) || 0;
  localStorage.setItem('karasa_rates', JSON.stringify(rates));
  closeModal('rateModal');
  showToast('Rates saved!', 'success');
}

function updateRatePreview() {
  const base = parseFloat(document.getElementById('rateBase').value) || 0;
  const pkm  = parseFloat(document.getElementById('ratePerKm').value) || 0;
  const pdrop= parseFloat(document.getElementById('ratePerDrop').value) || 0;
  const free = parseFloat(document.getElementById('rateFreeKm').value) || 0;
  const dist = Math.max(0, 10 - free);
  document.getElementById('ratePreviewVal').textContent = '₱' + (base + dist*pkm + 3*pdrop).toFixed(2);
}

function bindRateInputListeners() {
  ['rateBase','ratePerKm','ratePerDrop','rateFreeKm'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', updateRatePreview);
  });
}

// ── INIT ────────────────────────────────────────────────────────
async function init() {
  loadRates();
  bindRateInputListeners();
  const res = await fetch('/api/config').then(r => r.json()).catch(() => ({ hasKey: false }));
  if (!res.hasKey) {
    document.getElementById('apiWarning').classList.remove('hidden');
    return;
  }
  loadGoogleMaps(res.key);
}

function loadGoogleMaps(key) {
  const script = document.createElement('script');
  script.src = `https://maps.googleapis.com/maps/api/js?key=${key}&libraries=places&callback=initMap`;
  script.async = true;
  script.defer = true;
  document.head.appendChild(script);
}

window.initMap = function () {
  const center = { lat: 14.5995, lng: 120.9842 };
  map = new google.maps.Map(document.getElementById('map'), {
    center,
    zoom: 12,
    styles: [],               // day mode by default (no custom styles = Google default day)
    disableDefaultUI: false,
    zoomControl: true,
    streetViewControl: false,
    mapTypeControl: false,
    fullscreenControl: true
  });

  directionsRenderer = new google.maps.DirectionsRenderer({
    map,
    suppressMarkers: true,
    polylineOptions: {
      strokeColor: '#e8430a',   // bright orange-red route line
      strokeWeight: 5,
      strokeOpacity: 0.9
    }
  });

  document.getElementById('mapPlaceholder').style.display = 'none';
  setupPickupAutocomplete();
};

// ── MAP THEME TOGGLE ─────────────────────────────────────────────
function toggleMapTheme() {
  isDarkMap = document.getElementById('mapThemeToggle').checked;
  if (!map) return;
  map.setOptions({ styles: isDarkMap ? darkMapStyle() : [] });
  // Update route line color for visibility
  directionsRenderer.setOptions({
    polylineOptions: {
      strokeColor: isDarkMap ? '#f5a623' : '#e8430a',
      strokeWeight: 5,
      strokeOpacity: 0.9
    }
  });
}

// ── AUTOCOMPLETE ────────────────────────────────────────────────
let debounceTimers = {};

function setupPickupAutocomplete() {
  const input = document.getElementById('pickupInput');
  setupAutocomplete(input, document.getElementById('pickupDropdown'), 'pickup');
  // Remove pickup live pin if user clears the field
  input.addEventListener('input', () => {
    if (!input.value.trim()) removeLiveMarker('pickup');
  });
}

function setupModalAutocomplete() {
  setupAutocomplete(
    document.getElementById('modalAddressInput'),
    document.getElementById('modalDropdown'),
    'modal'
  );
}

function setupAutocomplete(input, dropdown, key) {
  // Remove old listeners by cloning
  const fresh = input.cloneNode(true);
  input.parentNode.replaceChild(fresh, input);
  fresh.addEventListener('input', () => {
    clearTimeout(debounceTimers[key]);
    const val = fresh.value.trim();
    if (val.length < 3) { dropdown.classList.remove('open'); return; }
    debounceTimers[key] = setTimeout(() => fetchSuggestions(val, dropdown, key), 300);
  });
  fresh.addEventListener('blur',  () => setTimeout(() => dropdown.classList.remove('open'), 200));
  fresh.addEventListener('focus', () => { if (dropdown.children.length) dropdown.classList.add('open'); });
}

async function fetchSuggestions(query, dropdown, key) {
  try {
    const res  = await fetch(`/api/places/autocomplete?input=${encodeURIComponent(query)}`);
    const data = await res.json();
    renderDropdown(data.predictions || [], dropdown, key);
  } catch(e) { console.error('Autocomplete error', e); }
}

function renderDropdown(predictions, dropdown, key) {
  dropdown.innerHTML = '';
  if (!predictions.length) { dropdown.classList.remove('open'); return; }
  predictions.slice(0, 6).forEach(p => {
    const el = document.createElement('div');
    el.className = 'autocomplete-item';
    el.innerHTML = `
      <div class="autocomplete-main">${p.structured_formatting?.main_text || p.description}</div>
      <div class="autocomplete-sec">${p.structured_formatting?.secondary_text || ''}</div>`;
    el.addEventListener('mousedown', e => {
      e.preventDefault();
      selectPlace(p.place_id, p.description, key);
      dropdown.classList.remove('open');
    });
    dropdown.appendChild(el);
  });
  dropdown.classList.add('open');
}

async function selectPlace(placeId, label, key) {
  try {
    const res  = await fetch(`/api/places/details?place_id=${placeId}`);
    const data = await res.json();
    const loc  = data.result?.geometry?.location;
    if (key === 'pickup') {
      document.getElementById('pickupInput').value  = label;
      document.getElementById('pickupPlaceId').value= placeId;
      if (loc) {
        document.getElementById('pickupLat').value = loc.lat;
        document.getElementById('pickupLng').value = loc.lng;
        dropLiveMarker('pickup', loc, 'A', '#22c55e', '#000', label);
      }
    } else if (key === 'modal') {
      document.getElementById('modalAddressInput').value = label;
      document.getElementById('modalPlaceId').value      = placeId;
      if (loc) {
        document.getElementById('modalLat').value = loc.lat;
        document.getElementById('modalLng').value = loc.lng;
        // store pending location for when stop is saved
        window._pendingStopLoc = { loc, label };
      }
    }
  } catch(e) { console.error('Place detail error', e); }
}

// ── LIVE PIN MANAGEMENT ──────────────────────────────────────────
function dropLiveMarker(key, loc, label, fillColor, textColor, title) {
  if (!map) return;
  // Remove old marker for this key
  if (liveMarkers[key]) { liveMarkers[key].setMap(null); delete liveMarkers[key]; }

  const marker = new google.maps.Marker({
    position: { lat: parseFloat(loc.lat), lng: parseFloat(loc.lng) },
    map,
    title,
    animation: google.maps.Animation.DROP,
    label: { text: label, color: textColor, fontWeight: 'bold', fontFamily: 'Space Mono, monospace' },
    icon:  { path: google.maps.SymbolPath.CIRCLE, fillColor, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2, scale: 14 }
  });

  // Info window on click
  const infoWin = new google.maps.InfoWindow({
    content: `<div style="font-family:sans-serif;padding:4px 6px;font-size:13px;color:#111"><strong>${label}</strong><br>${title}</div>`
  });
  marker.addListener('click', () => infoWin.open(map, marker));

  liveMarkers[key] = marker;
  fitMapToLiveMarkers();

  // Clear any stale route line since pins changed
  if (directionsRenderer) directionsRenderer.setDirections({ routes: [] });
}

function removeLiveMarker(key) {
  if (liveMarkers[key]) { liveMarkers[key].setMap(null); delete liveMarkers[key]; }
  fitMapToLiveMarkers();
}

function refreshAllLiveMarkers() {
  // Re-draw stop live markers based on current stops array
  // First remove all stop_* markers
  Object.keys(liveMarkers).forEach(k => {
    if (k.startsWith('stop_')) { liveMarkers[k].setMap(null); delete liveMarkers[k]; }
  });
  stops.forEach((s, i) => {
    if (s.lat && s.lng) {
      const isLast = i === stops.length - 1;
      dropLiveMarker(
        `stop_${i}`,
        { lat: s.lat, lng: s.lng },
        String(i + 1),
        isLast ? '#ef4444' : '#f5a623',
        isLast ? '#fff' : '#000',
        s.address
      );
    }
  });
}

function fitMapToLiveMarkers() {
  if (!map) return;
  const pts = Object.values(liveMarkers).map(m => m.getPosition()).filter(Boolean);
  if (!pts.length) return;
  if (pts.length === 1) { map.setCenter(pts[0]); map.setZoom(15); return; }
  const bounds = new google.maps.LatLngBounds();
  pts.forEach(p => bounds.extend(p));
  map.fitBounds(bounds, { top: 60, right: 40, bottom: 60, left: 40 });
}

// ── STOPS MANAGEMENT ───────────────────────────────────────────
function addStop() {
  editingStopIndex = -1;
  clearStopModal();
  document.getElementById('stopModalTitle').textContent  = '📍 Add Drop Stop';
  document.getElementById('stopModalSaveBtn').textContent= 'Add Stop';
  openModal('stopModal');
  setTimeout(() => { setupModalAutocomplete(); document.getElementById('modalAddressInput').focus(); }, 100);
}

function editStop(idx) {
  editingStopIndex = idx;
  const s = stops[idx];
  document.getElementById('stopModalTitle').textContent  = `✏️ Edit Stop ${idx + 1}`;
  document.getElementById('stopModalSaveBtn').textContent= 'Save Changes';
  document.getElementById('modalAddressInput').value = s.address;
  document.getElementById('modalPlaceId').value      = s.placeId  || '';
  document.getElementById('modalLat').value          = s.lat      || '';
  document.getElementById('modalLng').value          = s.lng      || '';
  document.getElementById('modalCustomerName').value = s.customerName || '';
  document.getElementById('modalContact').value      = s.contact  || '';
  document.getElementById('modalItems').value        = s.items    || '';
  document.getElementById('modalNotes').value        = s.notes    || '';
  document.getElementById('modalTime').value         = s.time     || '';
  openModal('stopModal');
  setTimeout(() => setupModalAutocomplete(), 100);
}

function removeStop(idx) {
  stops.splice(idx, 1);
  renderStops();
  refreshAllLiveMarkers();
  showToast('Stop removed');
}

function saveStop() {
  const addr = document.getElementById('modalAddressInput').value.trim();
  if (!addr) { showToast('Please enter a delivery address', 'error'); return; }
  const stop = {
    address:      addr,
    placeId:      document.getElementById('modalPlaceId').value,
    lat:          parseFloat(document.getElementById('modalLat').value)  || null,
    lng:          parseFloat(document.getElementById('modalLng').value)  || null,
    customerName: document.getElementById('modalCustomerName').value.trim(),
    contact:      document.getElementById('modalContact').value.trim(),
    items:        document.getElementById('modalItems').value.trim(),
    notes:        document.getElementById('modalNotes').value.trim(),
    time:         document.getElementById('modalTime').value,
  };
  if (editingStopIndex >= 0) {
    stops[editingStopIndex] = stop;
    showToast('Stop updated!', 'success');
  } else {
    stops.push(stop);
    showToast('Stop added!', 'success');
  }
  window._pendingStopLoc = null;
  renderStops();
  refreshAllLiveMarkers();
  closeModal('stopModal');
}

function clearStopModal() {
  ['modalAddressInput','modalCustomerName','modalContact','modalItems','modalNotes','modalTime']
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  ['modalPlaceId','modalLat','modalLng'].forEach(id => document.getElementById(id).value = '');
}

// ── RENDER STOPS WITH DRAG-TO-REORDER ──────────────────────────
let dragSrcIdx = null;

function renderStops() {
  const container = document.getElementById('stopsContainer');
  document.getElementById('dropCount').textContent = stops.length;

  if (!stops.length) { container.innerHTML = ''; return; }

  container.innerHTML = stops.map((s, i) => `
    <div class="stop-item" draggable="true" data-idx="${i}"
         ondragstart="onDragStart(event,${i})"
         ondragover="onDragOver(event)"
         ondrop="onDrop(event,${i})"
         ondragend="onDragEnd(event)">
      <div class="drag-handle" title="Drag to reorder">☰</div>
      <div class="stop-pin pin-n">${i + 1}</div>
      <div class="stop-info">
        <div class="stop-item-addr" title="${s.address}">${s.address}</div>
        ${s.customerName ? `<div class="stop-item-meta">👤 ${s.customerName}${s.contact ? ' · ' + s.contact : ''}</div>` : ''}
        ${s.items  ? `<div class="stop-item-meta">📦 ${s.items}</div>` : ''}
        ${s.notes  ? `<div class="stop-item-meta">📝 ${s.notes}</div>` : ''}
        ${s.time   ? `<div class="stop-item-meta">🕐 ${s.time}</div>` : ''}
      </div>
      <div class="stop-item-actions">
        <button class="btn-icon" onclick="editStop(${i})" title="Edit">✏️</button>
        <button class="btn-icon danger" onclick="removeStop(${i})" title="Remove">🗑️</button>
      </div>
    </div>
  `).join('');
}

// ── DRAG & DROP LOGIC ───────────────────────────────────────────
function onDragStart(e, idx) {
  dragSrcIdx = idx;
  e.dataTransfer.effectAllowed = 'move';
  e.currentTarget.classList.add('dragging');
}
function onDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.stop-item').forEach(el => el.classList.remove('drag-over'));
  e.currentTarget.classList.add('drag-over');
}
function onDrop(e, targetIdx) {
  e.preventDefault();
  if (dragSrcIdx === null || dragSrcIdx === targetIdx) return;
  const moved = stops.splice(dragSrcIdx, 1)[0];
  stops.splice(targetIdx, 0, moved);
  dragSrcIdx = null;
  renderStops();
  refreshAllLiveMarkers();
  showToast('Order updated!', 'success');
}
function onDragEnd(e) {
  dragSrcIdx = null;
  document.querySelectorAll('.stop-item').forEach(el => {
    el.classList.remove('dragging', 'drag-over');
  });
}

// ── CALCULATE ROUTE ─────────────────────────────────────────────
async function calculateRoute(optimize) {
  const pickupAddr = document.getElementById('pickupInput').value.trim();
  if (!pickupAddr)  { showToast('Please enter a pickup address', 'error'); return; }
  if (!stops.length){ showToast('Add at least one drop stop', 'error');  return; }
  if (!map)         { showToast('Google Maps not loaded. Check your API key.', 'error'); return; }

  const calcBtn = document.querySelector(optimize ? '.btn-optimize' : '.btn-calculate');
  calcBtn.innerHTML = '<span class="spinner"></span>' + (optimize ? ' Optimizing...' : ' Calculating...');
  calcBtn.disabled = true;

  try {
    const pickupLat = document.getElementById('pickupLat').value;
    const pickupLng = document.getElementById('pickupLng').value;
    const origin    = pickupLat ? `${pickupLat},${pickupLng}` : pickupAddr;

    const lastStop  = stops[stops.length - 1];
    const dest      = lastStop.lat ? `${lastStop.lat},${lastStop.lng}` : lastStop.address;
    const waypoints = stops.slice(0, -1).map(s => s.lat ? `${s.lat},${s.lng}` : s.address);

    const res  = await fetch('/api/directions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin, destination: dest, waypoints, optimize })
    });
    const data = await res.json();

    if (data.status !== 'OK') throw new Error(data.error_message || `Directions API: ${data.status}`);

    const route = data.routes[0];

    // Re-order stops if optimized
    if (optimize && route.waypoint_order?.length) {
      const middle  = stops.slice(0, -1);
      const lastS   = stops[stops.length - 1];
      stops = [...route.waypoint_order.map(i => middle[i]), lastS];
      renderStops();
      showToast('Route optimized! ✨', 'success');
    }

    // Draw route line on map
    directionsRenderer.setDirections({ routes: data.routes, geocoded_waypoints: data.geocoded_waypoints, request: {} });

    // Compute totals
    let totalMeters = 0;
    route.legs.forEach(leg => { totalMeters += leg.distance.value; });
    const totalKm = totalMeters / 1000;
    const fare    = computeFare(totalKm, stops.length);

    displaySummary(totalKm, fare, stops.length);

    // Custom numbered markers
    clearMarkers();
    addCustomMarker(route.legs[0].start_location, 'A', '#22c55e', '#000');
    route.legs.forEach((leg, i) => {
      const isLast  = i === route.legs.length - 1;
      addCustomMarker(leg.end_location, String(i+1), isLast ? '#ef4444' : '#f5a623', isLast ? '#fff' : '#000');
    });

    // Save to history
    const rider = document.getElementById('riderName').value.trim() || '—';
    saveToHistory(pickupAddr, stops, totalKm, fare, rider);

  } catch(e) {
    console.error(e);
    showToast('Error: ' + e.message, 'error');
  } finally {
    calcBtn.innerHTML = optimize ? '🗺️ Optimize Route' : 'Calculate';
    calcBtn.disabled  = false;
  }
}

// ── FARE ────────────────────────────────────────────────────────
function computeFare(km, dropCount) {
  const chargeableKm = Math.max(0, km - rates.freeKm);
  return {
    base:  rates.baseFare,
    dist:  chargeableKm * rates.perKm,
    drops: dropCount * rates.perDrop,
    total: rates.baseFare + chargeableKm * rates.perKm + dropCount * rates.perDrop
  };
}

function displaySummary(km, fare, dropCount) {
  const rider = document.getElementById('riderName').value.trim() || '—';
  document.getElementById('summarySection').style.display = 'block';
  document.getElementById('sumRider').textContent      = rider;
  document.getElementById('sumDistance').textContent   = km.toFixed(2) + ' km';
  document.getElementById('sumBase').textContent       = '₱' + fare.base.toFixed(2);
  document.getElementById('sumDistCharge').textContent = '₱' + fare.dist.toFixed(2);
  document.getElementById('sumDropCount').textContent  = dropCount;
  document.getElementById('sumDropCharge').textContent = '₱' + fare.drops.toFixed(2);
  document.getElementById('sumTotal').textContent      = '₱' + fare.total.toFixed(2);
}

// ── MARKERS ─────────────────────────────────────────────────────
function clearMarkers() {
  markers.forEach(m => m.setMap(null));
  markers = [];
}
function addCustomMarker(position, label, fillColor, textColor) {
  const marker = new google.maps.Marker({
    position,
    map,
    label: { text: label, color: textColor, fontWeight: 'bold', fontFamily: 'Space Mono, monospace' },
    icon:  { path: google.maps.SymbolPath.CIRCLE, fillColor, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2, scale: 14 }
  });
  markers.push(marker);
}

// ── HISTORY ─────────────────────────────────────────────────────
function saveToHistory(pickup, stops, km, fare, rider) {
  const history = JSON.parse(localStorage.getItem('karasa_history') || '[]');
  history.unshift({
    date:   new Date().toLocaleString('en-PH'),
    rider,
    pickup,
    stops:  stops.map(s => ({ address: s.address, customer: s.customerName, contact: s.contact, items: s.items })),
    km:     km.toFixed(2),
    base:   fare.base.toFixed(2),
    dist:   fare.dist.toFixed(2),
    drops:  fare.drops.toFixed(2),
    total:  fare.total.toFixed(2)
  });
  localStorage.setItem('karasa_history', JSON.stringify(history.slice(0, 100)));
}

function showHistory() {
  const history = JSON.parse(localStorage.getItem('karasa_history') || '[]');
  const list = document.getElementById('historyList');

  if (!history.length) {
    list.innerHTML = '<div class="history-empty">No delivery history yet.<br>Complete a route calculation to see it here.</div>';
  } else {
    list.innerHTML = history.map((h, i) => `
      <div class="history-entry">
        <div class="history-entry-header">
          <div>
            <span class="history-date">📅 ${h.date}</span>
            ${h.rider && h.rider !== '—' ? `<span class="history-rider">🏍️ ${h.rider}</span>` : ''}
          </div>
          <span class="history-total">₱${h.total}</span>
        </div>
        <div class="history-meta">
          ${h.stops.length} drop(s) · ${h.km} km
          · Base ₱${h.base} + Dist ₱${h.dist} + Drops ₱${h.drops}
        </div>
        <div class="history-stops-list">
          <div class="history-stop-row"><span class="hs-pin hs-a">A</span> <span>${h.pickup}</span></div>
          ${h.stops.map((s, j) => `
            <div class="history-stop-row">
              <span class="hs-pin hs-n">${j+1}</span>
              <span>${s.address}${s.customer ? ' — ' + s.customer : ''}${s.items ? ' · ' + s.items : ''}</span>
            </div>`).join('')}
        </div>
      </div>
    `).join('');
  }
  openModal('historyModal');
}

function clearHistory() {
  if (!confirm('Clear all delivery history? This cannot be undone.')) return;
  localStorage.removeItem('karasa_history');
  showHistory();
  showToast('History cleared');
}

// ── EXPORT CSV ───────────────────────────────────────────────────
function exportHistory() {
  const history = JSON.parse(localStorage.getItem('karasa_history') || '[]');
  if (!history.length) { showToast('No history to export', 'error'); return; }

  const rows = [
    ['Date', 'Rider', 'Pickup', 'Drops', 'Total KM', 'Base Fare', 'Distance Charge', 'Drop Charge', 'Total Fare',
     'Stop 1', 'Stop 2', 'Stop 3', 'Stop 4', 'Stop 5', 'Stop 6', 'Stop 7', 'Stop 8']
  ];

  history.forEach(h => {
    const stopCols = h.stops.map(s =>
      [s.address, s.customer, s.contact, s.items].filter(Boolean).join(' | ')
    );
    rows.push([
      h.date,
      h.rider || '—',
      h.pickup,
      h.stops.length,
      h.km,
      '₱' + h.base,
      '₱' + h.dist,
      '₱' + h.drops,
      '₱' + h.total,
      ...stopCols
    ]);
  });

  const csv     = rows.map(r => r.map(cell => `"${String(cell || '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob    = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' }); // BOM for Excel PH locale
  const url     = URL.createObjectURL(blob);
  const a       = document.createElement('a');
  const today   = new Date().toLocaleDateString('en-PH').replace(/\//g, '-');
  a.href        = url;
  a.download    = `karasa-delivery-history-${today}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Exported! 📥', 'success');
}

// ── MODALS ───────────────────────────────────────────────────────
function openModal(id)  { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }
function showSetup()    { openModal('setupModal'); }
function showRateSettings() { loadRates(); updateRatePreview(); openModal('rateModal'); }

document.querySelectorAll('.modal-backdrop').forEach(b => {
  b.addEventListener('click', e => { if (e.target === b) b.classList.remove('open'); });
});

// ── TOAST ────────────────────────────────────────────────────────
let toastTimer;
function showToast(msg, type = '') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast show ' + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 3000);
}

// ── NEW DELIVERY ─────────────────────────────────────────────────
function newDelivery() {
  ['pickupInput','pickupPlaceId','pickupLat','pickupLng'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('riderName').value = '';
  stops = [];
  renderStops();
  document.getElementById('summarySection').style.display = 'none';
  clearMarkers();
  // Clear all live markers
  Object.values(liveMarkers).forEach(m => m.setMap(null));
  liveMarkers = {};
  if (directionsRenderer) directionsRenderer.setDirections({ routes: [] });
  showToast('New delivery started');
}

// ── DARK MAP STYLE ───────────────────────────────────────────────
function darkMapStyle() {
  return [
    { elementType: 'geometry',            stylers: [{ color: '#1a1a2e' }] },
    { elementType: 'labels.text.stroke',  stylers: [{ color: '#1a1a2e' }] },
    { elementType: 'labels.text.fill',    stylers: [{ color: '#8a8a9a' }] },
    { featureType: 'administrative',      elementType: 'geometry', stylers: [{ visibility: 'off' }] },
    { featureType: 'poi',                 stylers: [{ visibility: 'off' }] },
    { featureType: 'road',                elementType: 'geometry',       stylers: [{ color: '#2c2c3e' }] },
    { featureType: 'road',                elementType: 'geometry.stroke', stylers: [{ color: '#212121' }] },
    { featureType: 'road',                elementType: 'labels.text.fill', stylers: [{ color: '#9ca5b3' }] },
    { featureType: 'road.highway',        elementType: 'geometry',        stylers: [{ color: '#3a3a5a' }] },
    { featureType: 'road.highway',        elementType: 'labels.text.fill', stylers: [{ color: '#f3d19c' }] },
    { featureType: 'transit',             stylers: [{ visibility: 'off' }] },
    { featureType: 'water',               elementType: 'geometry',       stylers: [{ color: '#0e1626' }] },
    { featureType: 'water',               elementType: 'labels.text.fill', stylers: [{ color: '#515c6d' }] },
  ];
}

// ── BOOT ────────────────────────────────────────────────────────
init();

// ── API USAGE MONITOR ─────────────────────────────────────────────
async function showUsage() {
  openModal('usageModal');
  const body = document.getElementById('usageModalBody');
  body.innerHTML = '<div class="usage-loading">⏳ Loading usage data...</div>';

  try {
    const data = await fetch('/api/usage').then(r => r.json());
    renderUsageModal(data);
  } catch(e) {
    body.innerHTML = '<div class="usage-loading">❌ Could not load usage data.</div>';
  }
}

function renderUsageModal(d) {
  const pct       = d.pct.toFixed(2);
  const totalCost = d.totalCost.toFixed(4);
  const remaining = d.remaining.toFixed(2);
  const month     = new Date(d.counts.month).toLocaleString('en-PH', { month: 'long', year: 'numeric' });

  // Color thresholds
  const barColor = d.pct < 50 ? 'var(--green)' : d.pct < 80 ? 'var(--accent)' : 'var(--red)';
  const statusEmoji = d.pct < 50 ? '✅' : d.pct < 80 ? '⚠️' : '🚨';

  const rows = [
    { label: 'Maps Page Load',      key: 'maps_loads',    price: '$7.00/1k',   count: d.counts.maps_loads,    cost: d.cost.maps_loads },
    { label: 'Address Autocomplete',key: 'autocomplete',  price: '$2.83/1k',   count: d.counts.autocomplete,  cost: d.cost.autocomplete },
    { label: 'Place Details',       key: 'place_details', price: '$17.00/1k',  count: d.counts.place_details, cost: d.cost.place_details },
    { label: 'Route Calculation',   key: 'directions',    price: '$5.00/1k',   count: d.counts.directions,    cost: d.cost.directions },
  ];

  document.getElementById('usageModalBody').innerHTML = `
    <div class="usage-month">📅 Current billing period: <strong>${month}</strong></div>

    <div class="usage-hero">
      <div class="usage-hero-left">
        <div class="usage-big-num" style="color:${barColor}">$${totalCost}</div>
        <div class="usage-big-label">estimated used of $${d.freeCredit.toFixed(0)} free credit</div>
      </div>
      <div class="usage-hero-right">
        <div class="usage-big-num" style="color:var(--green)">$${remaining}</div>
        <div class="usage-big-label">remaining free credit</div>
      </div>
    </div>

    <div class="usage-bar-wrap">
      <div class="usage-bar-track">
        <div class="usage-bar-fill" style="width:${pct}%;background:${barColor}"></div>
      </div>
      <div class="usage-bar-labels">
        <span>${statusEmoji} ${pct}% of free tier used</span>
        <span style="color:var(--text3)">$0 ──────────── $${d.freeCredit.toFixed(0)}</span>
      </div>
    </div>

    <div class="usage-table">
      <div class="usage-table-header">
        <span>API Call Type</span>
        <span>Price</span>
        <span>Calls This Month</span>
        <span>Est. Cost</span>
      </div>
      ${rows.map(r => `
        <div class="usage-table-row">
          <span>${r.label}</span>
          <span class="usage-price">${r.price}</span>
          <span class="usage-count">${r.count.toLocaleString()}</span>
          <span class="usage-cost">$${r.cost.toFixed(4)}</span>
        </div>
      `).join('')}
      <div class="usage-table-row usage-table-total">
        <span>TOTAL</span>
        <span></span>
        <span class="usage-count">${(d.counts.maps_loads + d.counts.autocomplete + d.counts.place_details + d.counts.directions).toLocaleString()}</span>
        <span class="usage-cost" style="color:${barColor}">$${totalCost}</span>
      </div>
    </div>

    <div class="usage-tips">
      <div class="usage-tip ${d.pct < 50 ? 'tip-ok' : d.pct < 80 ? 'tip-warn' : 'tip-danger'}">
        ${d.pct < 50
          ? '🟢 You\'re well within the free tier. No worries!'
          : d.pct < 80
          ? '🟡 Getting there. Avoid typing fast in address search to reduce autocomplete calls.'
          : '🔴 Nearing the limit! Consider setting a budget alert in Google Cloud Console.'}
      </div>
      <div class="usage-tip tip-info">
        💡 Tip: Autocomplete is the most frequent call. The app already delays 300ms between keystrokes to save calls.
      </div>
    </div>
  `;

  // Update nav button color
  updateUsageNavBtn(d.pct);
}

function updateUsageNavBtn(pct) {
  const dot = document.getElementById('usageDot');
  const btn = document.getElementById('usageNavBtn');
  if (!dot) return;
  if (pct < 50) {
    dot.style.background = 'var(--green)';
    btn.title = `API Usage: ${pct.toFixed(1)}% used — All good!`;
  } else if (pct < 80) {
    dot.style.background = 'var(--accent)';
    btn.title = `API Usage: ${pct.toFixed(1)}% used — Getting close`;
  } else {
    dot.style.background = 'var(--red)';
    btn.title = `API Usage: ${pct.toFixed(1)}% used — Near limit!`;
  }
}

async function resetUsage() {
  if (!confirm('Reset the API usage counter? Only do this at the start of a new billing month.')) return;
  await fetch('/api/usage/reset', { method: 'POST' });
  showUsage();
  showToast('Usage counter reset', 'success');
}

// Track map load when Google Maps initializes & update nav dot
const _origInitMap = window.initMap;
window.initMap = function() {
  _origInitMap();
  fetch('/api/usage/track-map-load', { method: 'POST' });
  // Quietly load usage for the nav dot
  fetch('/api/usage').then(r => r.json()).then(d => updateUsageNavBtn(d.pct)).catch(() => {});
};
