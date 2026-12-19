// ================= COLLAPSIBLE BOTTOM PANEL =================
const bottomPanel = document.getElementById('bottom-panel');
const panelToggle = document.getElementById('panel-toggle');
const panelToggleText = document.getElementById('panel-toggle-text');

function setPanelCollapsed(collapsed) {
    bottomPanel.classList.toggle('collapsed', collapsed);
    panelToggleText.textContent = collapsed ? 'Show Telemetry' : 'Hide Telemetry';
}

panelToggle.addEventListener('click', () => {
    const isCollapsed = bottomPanel.classList.contains('collapsed');
    setPanelCollapsed(!isCollapsed);
});

// Start collapsed on mobile screens so the map gets maximum visibility
if (window.innerWidth <= 600) {
    setPanelCollapsed(true);
}

// ================= MAP INITIALIZATION =================
const tileLayers = {
    street: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors'
    }),
    satellite: L.layerGroup([
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 19,
            attribution: 'Tiles &copy; Esri'
        }),
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 19
        })
    ])
};

const map = L.map('map', {
    center: [20.5937, 78.9629],
    zoom: 5,
    zoomControl: false,
    layers: [tileLayers.street]
});

let currentTileLayer = tileLayers.street;
let userMarker = null;
let accuracyCircle = null;
let trailPolyline = L.polyline([], {
    color: '#3b82f6',
    weight: 4,
    opacity: 0.85
}).addTo(map);

// Custom pulsing icon
const pulsingIcon = L.divIcon({
    className: '',
    html: '<div class="user-dot"></div>',
    iconSize: [16, 16],
    iconAnchor: [8, 8]
});

// ================= STATE =================
let watchId = null;
let isWatching = false;
let currentCoords = null;
let trailCoords = [];
let trailPoints = []; // Stores { lat, lng, alt, time } for GPX/JSON export
let totalDistanceMeters = 0;
let maxSpeedKmh = 0;
let watchStartTime = null;
let elapsedTimer = null;
let wakeLock = null;
let lastGeocodeTime = 0;

// ================= DOM ELEMENTS =================
const btnLocate = document.getElementById('btn-locate');
const btnWatch = document.getElementById('btn-watch');
const btnStop = document.getElementById('btn-stop');
const btnCopy = document.getElementById('btn-copy');
const btnShare = document.getElementById('btn-share');
const statusBanner = document.getElementById('status-banner');
const addressDisplay = document.getElementById('address-display');
const coordsDisplay = document.getElementById('coords-display');
const signalBadge = document.getElementById('signal-badge');

const statSpeed = document.getElementById('stat-speed');
const statHeading = document.getElementById('stat-heading');
const compassNeedle = document.getElementById('compass-needle');
const statAccuracy = document.getElementById('stat-accuracy');
const statAltitude = document.getElementById('stat-altitude');
const statDistance = document.getElementById('stat-distance');
const statElapsed = document.getElementById('stat-elapsed');
const statMaxSpeed = document.getElementById('stat-max-speed');
const statWakeLock = document.getElementById('stat-wakelock');

// ================= HELPERS =================
let bannerTimeout;
function showStatus(msg, isError = false) {
    statusBanner.textContent = msg;
    statusBanner.classList.toggle('error', isError);
    statusBanner.classList.remove('hidden');
    clearTimeout(bannerTimeout);
    bannerTimeout = setTimeout(() => statusBanner.classList.add('hidden'), 3500);
}

// Haversine formula: distance in meters between two lat/lng pairs
function haversineDistance(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = deg => deg * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatElapsed(ms) {
    const totalSec = Math.floor(ms / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = n => String(n).padStart(2, '0');
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

// ================= REVERSE GEOCODING (NOMINATIM) =================
async function reverseGeocode(lat, lon) {
    const now = Date.now();
    if (now - lastGeocodeTime < 15000) return; // Throttle to once every 15s
    lastGeocodeTime = now;

    try {
        const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}`);
        const data = await res.json();
        if (data && data.display_name) {
            addressDisplay.textContent = data.display_name;
        }
    } catch {
        addressDisplay.textContent = 'Address unavailable (offline or blocked)';
    }
}

// ================= POSITION HANDLER =================
function handlePosition(position) {
    const { latitude, longitude, accuracy, altitude, speed, heading } = position.coords;
    currentCoords = { lat: latitude, lng: longitude };

    // Update coordinates text
    coordsDisplay.textContent = `Lat: ${latitude.toFixed(6)} , Lng: ${longitude.toFixed(6)}`;

    // Update map marker & accuracy halo
    const latLng = [latitude, longitude];
    if (!userMarker) {
        userMarker = L.marker(latLng, { icon: pulsingIcon }).addTo(map);
        accuracyCircle = L.circle(latLng, {
            radius: accuracy,
            color: '#3b82f6',
            fillColor: '#3b82f6',
            fillOpacity: 0.15,
            weight: 1
        }).addTo(map);
        map.setView(latLng, 16);
    } else {
        userMarker.setLatLng(latLng);
        accuracyCircle.setLatLng(latLng).setRadius(accuracy);
        map.panTo(latLng, { animate: true });
    }

    // Signal quality badge
    statAccuracy.innerHTML = `±${Math.round(accuracy)} <small>m</small>`;
    signalBadge.classList.remove('high', 'medium', 'low');
    if (accuracy <= 20) {
        signalBadge.textContent = 'High GPS';
        signalBadge.classList.add('high');
    } else if (accuracy <= 60) {
        signalBadge.textContent = 'Medium GPS';
        signalBadge.classList.add('medium');
    } else {
        signalBadge.textContent = 'Low GPS';
        signalBadge.classList.add('low');
    }

    // Altitude
    statAltitude.innerHTML = altitude !== null ? `${Math.round(altitude)} <small>m</small>` : `-- <small>m</small>`;

    // Speed & Max Speed
    const speedKmh = speed !== null && speed >= 0 ? speed * 3.6 : 0;
    statSpeed.innerHTML = `${speedKmh.toFixed(1)} <small>km/h</small>`;
    if (isWatching && speedKmh > maxSpeedKmh) {
        maxSpeedKmh = speedKmh;
        statMaxSpeed.innerHTML = `${maxSpeedKmh.toFixed(1)} <small>km/h</small>`;
    }

    // Heading / Compass
    if (heading !== null && !isNaN(heading)) {
        statHeading.textContent = `${Math.round(heading)}°`;
        compassNeedle.style.transform = `rotate(${heading}deg)`;
    } else {
        statHeading.textContent = `--°`;
    }

    // Live Watch Trail & Distance
    // Live Watch Trail & Distance
    if (isWatching) {
        const pointData = {
            lat: latitude,
            lng: longitude,
            alt: altitude,
            time: new Date(position.timestamp).toISOString()
        };

        if (trailCoords.length > 0) {
            const last = trailCoords[trailCoords.length - 1];
            const dist = haversineDistance(last[0], last[1], latitude, longitude);
            // Ignore tiny GPS jitter under 2 meters
            if (dist >= 2) {
                totalDistanceMeters += dist;
                trailCoords.push(latLng);
                trailPoints.push(pointData);
                trailPolyline.setLatLngs(trailCoords);
                statDistance.innerHTML = `${(totalDistanceMeters / 1000).toFixed(2)} <small>km</small>`;
            }
        } else {
            trailCoords.push(latLng);
            trailPoints.push(pointData);
            trailPolyline.setLatLngs(trailCoords);
        }
    }

    reverseGeocode(latitude, longitude);

    renderSavedPlaces();
    checkGeofence(latitude, longitude);
}

function handleError(err) {
    const messages = {
        1: 'Location permission denied. Please allow access in browser settings.',
        2: 'Position unavailable. Check your GPS or network connection.',
        3: 'Location request timed out. Try again.'
    };
    showStatus(messages[err.code] || 'An unknown location error occurred.', true);
}

// ================= SCREEN WAKE LOCK =================
async function requestWakeLock() {
    if ('wakeLock' in navigator) {
        try {
            wakeLock = await navigator.wakeLock.request('screen');
            statWakeLock.textContent = 'Active';
            wakeLock.addEventListener('release', () => {
                statWakeLock.textContent = 'Off';
            });
        } catch {
            statWakeLock.textContent = 'Unavailable';
        }
    } else {
        statWakeLock.textContent = 'Unsupported';
    }
}

function releaseWakeLock() {
    if (wakeLock) {
        wakeLock.release();
        wakeLock = null;
    }
}

// ================= CONTROLS =================
const geoOptions = { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 };

// 1. One-time Snapshot (replaces getLocation.html)
btnLocate.addEventListener('click', () => {
    if (!navigator.geolocation) return showStatus('Geolocation not supported.', true);
    showStatus('Fetching your location...');
    lastGeocodeTime = 0; // Force fresh address lookup
    navigator.geolocation.getCurrentPosition(handlePosition, handleError, geoOptions);
});

// 2. Live Watch Mode (replaces positionUpdate.html)
btnWatch.addEventListener('click', () => {
    if (!navigator.geolocation) return showStatus('Geolocation not supported.', true);
    if (isWatching) return;

    isWatching = true;
    trailCoords = [];
    trailPoints = [];
    totalDistanceMeters = 0;
    maxSpeedKmh = 0;
    trailPolyline.setLatLngs([]);
    statDistance.innerHTML = `0.00 <small>km</small>`;
    statMaxSpeed.innerHTML = `0.0 <small>km/h</small>`;

    watchStartTime = Date.now();
    elapsedTimer = setInterval(() => {
        statElapsed.textContent = formatElapsed(Date.now() - watchStartTime);
    }, 1000);

    btnWatch.disabled = true;
    btnStop.disabled = false;
    requestWakeLock();
    showStatus('Live tracking started.');

    watchId = navigator.geolocation.watchPosition(handlePosition, handleError, geoOptions);
});

// 3. Stop Watch
btnStop.addEventListener('click', () => {
    if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
    }
    isWatching = false;
    clearInterval(elapsedTimer);
    releaseWakeLock();
    btnWatch.disabled = false;
    btnStop.disabled = true;
    saveCurrentTrip();
    showStatus('Live tracking stopped.');
});

// 4. Copy Coordinates
btnCopy.addEventListener('click', async () => {
    if (!currentCoords) return showStatus('Locate yourself first to copy coordinates.', true);
    const text = `${currentCoords.lat.toFixed(6)}, ${currentCoords.lng.toFixed(6)}`;
    await navigator.clipboard.writeText(text);
    showStatus(`Copied: ${text}`);
});

// 5. Share Location
btnShare.addEventListener('click', async () => {
    if (!currentCoords) return showStatus('Locate yourself first to share.', true);
    const mapsUrl = `https://www.google.com/maps?q=${currentCoords.lat},${currentCoords.lng}`;
    if (navigator.share) {
        try {
            await navigator.share({
                title: 'My Current Location',
                text: `Here is my location (${addressDisplay.textContent}):`,
                url: mapsUrl
            });
        } catch { /* user cancelled share */ }
    } else {
        await navigator.clipboard.writeText(mapsUrl);
        showStatus('Google Maps link copied to clipboard!');
    }
});

// 6. Map Style Switcher
const mapEl = document.getElementById('map');

document.querySelectorAll('.style-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const style = btn.dataset.style;
        const targetLayer = style === 'satellite' ? tileLayers.satellite : tileLayers.street;

        if (targetLayer !== currentTileLayer) {
            map.removeLayer(currentTileLayer);
            currentTileLayer = targetLayer;
            currentTileLayer.addTo(map);
        }

        mapEl.classList.toggle('dark-tiles', style === 'dark');

        document.querySelectorAll('.style-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
    });
});

// ================= PHASE 2: SAVED PLACES & GEOFENCE =================
const btnSavePin = document.getElementById('btn-save-pin');
const btnPlaces = document.getElementById('btn-places');
const placesDrawer = document.getElementById('places-drawer');
const closeDrawerBtn = document.getElementById('close-drawer');
const pinLabelInput = document.getElementById('pin-label');
const pinNoteInput = document.getElementById('pin-note');
const confirmSavePinBtn = document.getElementById('confirm-save-pin');
const placesListEl = document.getElementById('places-list');
const geofenceCard = document.getElementById('geofence-card');
const geofenceDetails = document.getElementById('geofence-details');
const btnClearGeofence = document.getElementById('btn-clear-geofence');

let savedPlaces = JSON.parse(localStorage.getItem('geoTrackPlaces')) || [];
let placeMarkers = {};
let activeGeofence = null; // { id, name, lat, lng, radius, wasInside }
let geofenceCircle = null;

// Calculate compass bearing (N, NE, E, etc.) from point A to point B
function getCompassBearing(lat1, lon1, lat2, lon2) {
    const toRad = d => d * Math.PI / 180;
    const toDeg = r => r * 180 / Math.PI;
    const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
        Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
    const brng = (toDeg(Math.atan2(y, x)) + 360) % 360;
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return dirs[Math.round(brng / 45) % 8];
}

// Subtle alert beep using Web Audio API
function playAlertChime() {
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        gain.gain.setValueAtTime(0.15, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.5);
    } catch { /* ignore audio block */ }
}

function savePlacesToStorage() {
    localStorage.setItem('geoTrackPlaces', JSON.stringify(savedPlaces));
}

function syncPlaceMarkers() {
    Object.values(placeMarkers).forEach(m => map.removeLayer(m));
    placeMarkers = {};

    savedPlaces.forEach(place => {
        const marker = L.marker([place.lat, place.lng]).addTo(map);
        marker.bindPopup(`<b>${place.name}</b>${place.note ? '<br>' + place.note : ''}`);
        placeMarkers[place.id] = marker;
    });
}

function renderSavedPlaces() {
    if (savedPlaces.length === 0) {
        placesListEl.innerHTML = `<p class="empty-places">No saved places yet. Locate yourself and save a pin!</p>`;
        return;
    }

    placesListEl.innerHTML = savedPlaces.map(place => {
        let distBadge = '';
        if (currentCoords) {
            const distM = haversineDistance(currentCoords.lat, currentCoords.lng, place.lat, place.lng);
            const dir = getCompassBearing(currentCoords.lat, currentCoords.lng, place.lat, place.lng);
            const distText = distM >= 1000 ? `${(distM / 1000).toFixed(2)} km` : `${Math.round(distM)} m`;
            distBadge = `<span class="place-distance">${distText} ${dir}</span>`;
        }

        return `
            <div class="place-item">
                <div class="place-item-top">
                    <span class="place-name">${place.name}</span>
                    ${distBadge}
                </div>
                ${place.note ? `<div class="place-note">${place.note}</div>` : ''}
                <div class="place-actions">
                    <button onclick="flyToPlace('${place.id}')"><i class="material-icons">near_me</i> View</button>
                    <button onclick="setGeofence('${place.id}')"><i class="material-icons">radar</i> Geofence</button>
                    <button class="del-btn" onclick="deletePlace('${place.id}')"><i class="material-icons">delete</i></button>
                </div>
            </div>
        `;
    }).join('');
}

window.flyToPlace = function (id) {
    const place = savedPlaces.find(p => p.id === id);
    if (!place) return;
    map.flyTo([place.lat, place.lng], 17);
    if (placeMarkers[id]) placeMarkers[id].openPopup();
    placesDrawer.classList.remove('open');
};

window.deletePlace = function (id) {
    savedPlaces = savedPlaces.filter(p => p.id !== id);
    if (activeGeofence && activeGeofence.id === id) clearGeofence();
    savePlacesToStorage();
    syncPlaceMarkers();
    renderSavedPlaces();
};

window.setGeofence = function (id) {
    const place = savedPlaces.find(p => p.id === id);
    if (!place) return;
    const input = prompt(`Set geofence radius in meters for "${place.name}":`, '250');
    const radius = parseInt(input, 10);
    if (!radius || radius < 10) return showStatus('Please enter a valid radius (min 10m).', true);

    if (geofenceCircle) map.removeLayer(geofenceCircle);
    geofenceCircle = L.circle([place.lat, place.lng], {
        radius,
        color: '#f59e0b',
        fillColor: '#f59e0b',
        fillOpacity: 0.12,
        dashArray: '6, 6',
        weight: 2
    }).addTo(map);

    let initiallyInside = null;
    if (currentCoords) {
        initiallyInside = haversineDistance(currentCoords.lat, currentCoords.lng, place.lat, place.lng) <= radius;
    }

    activeGeofence = { id: place.id, name: place.name, lat: place.lat, lng: place.lng, radius, wasInside: initiallyInside };
    geofenceCard.classList.remove('hidden');
    geofenceDetails.textContent = `${place.name} (${radius}m) — ${initiallyInside ? 'Inside' : 'Outside'}`;
    map.flyTo([place.lat, place.lng], 16);
    showStatus(`Geofence active around "${place.name}" (${radius}m).`);
};

function clearGeofence() {
    if (geofenceCircle) {
        map.removeLayer(geofenceCircle);
        geofenceCircle = null;
    }
    activeGeofence = null;
    geofenceCard.classList.add('hidden');
}

function checkGeofence(lat, lng) {
    if (!activeGeofence) return;
    const dist = haversineDistance(lat, lng, activeGeofence.lat, activeGeofence.lng);
    const isInside = dist <= activeGeofence.radius;

    geofenceDetails.textContent = `${activeGeofence.name} (${activeGeofence.radius}m) — ${isInside ? 'Inside' : 'Outside'} (${Math.round(dist)}m)`;

    if (activeGeofence.wasInside !== null && isInside !== activeGeofence.wasInside) {
        playAlertChime();
        showStatus(
            isInside
                ? `Entered geofence: ${activeGeofence.name}!`
                : `Exited geofence: ${activeGeofence.name}!`
        );
    }
    activeGeofence.wasInside = isInside;
}

// Drawer & Save Pin Button Events
btnPlaces.addEventListener('click', () => {
    renderSavedPlaces();
    placesDrawer.classList.toggle('open');
});

btnSavePin.addEventListener('click', () => {
    placesDrawer.classList.add('open');
    pinLabelInput.focus();
});

closeDrawerBtn.addEventListener('click', () => {
    placesDrawer.classList.remove('open');
});

confirmSavePinBtn.addEventListener('click', () => {
    if (!currentCoords) return showStatus('Click "Locate Me" first to get your current coordinates.', true);
    const name = pinLabelInput.value.trim() || `Pin ${savedPlaces.length + 1}`;
    const note = pinNoteInput.value.trim();

    savedPlaces.unshift({
        id: String(Date.now()),
        name,
        note,
        lat: currentCoords.lat,
        lng: currentCoords.lng
    });

    pinLabelInput.value = '';
    pinNoteInput.value = '';
    savePlacesToStorage();
    syncPlaceMarkers();
    renderSavedPlaces();
    showStatus(`Saved "${name}"!`);
});

btnClearGeofence.addEventListener('click', () => {
    clearGeofence();
    showStatus('Geofence cleared.');
});

// Initialize saved markers on page load
syncPlaceMarkers();
renderSavedPlaces();

// ================= PHASE 3: TRIP HISTORY, REPLAY & EXPORT =================
const btnHistory = document.getElementById('btn-history');
const historyDrawer = document.getElementById('history-drawer');
const closeHistoryBtn = document.getElementById('close-history');
const tripsListEl = document.getElementById('trips-list');
const replayBanner = document.getElementById('replay-banner');
const replayTitle = document.getElementById('replay-title');
const btnClearReplay = document.getElementById('btn-clear-replay');

let savedTrips = JSON.parse(localStorage.getItem('geoTrackTrips')) || [];
let replayLayerGroup = L.layerGroup().addTo(map);
let replayInterval = null;

function saveTripsToStorage() {
    localStorage.setItem('geoTrackTrips', JSON.stringify(savedTrips));
}

function saveCurrentTrip() {
    if (trailPoints.length < 2) return;

    const now = new Date();
    const label = now.toLocaleString([], {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    });

    const trip = {
        id: String(Date.now()),
        name: `Trip — ${label}`,
        date: now.toISOString(),
        distanceMeters: totalDistanceMeters,
        durationMs: watchStartTime ? Date.now() - watchStartTime : 0,
        maxSpeedKmh: maxSpeedKmh,
        points: trailPoints
    };

    savedTrips.unshift(trip);
    saveTripsToStorage();
    renderTripHistory();
    showStatus(`Saved "${trip.name}" to Trip History!`);
}

function renderTripHistory() {
    if (savedTrips.length === 0) {
        tripsListEl.innerHTML = `<p class="empty-places">No trips recorded yet. Use "Start Watch" and move around, then click "Stop" to save a trip.</p>`;
        return;
    }

    tripsListEl.innerHTML = savedTrips.map(trip => {
        const distKm = (trip.distanceMeters / 1000).toFixed(2);
        const durText = formatElapsed(trip.durationMs);
        const maxSpd = (trip.maxSpeedKmh || 0).toFixed(1);

        return `
            <div class="place-item">
                <div class="place-item-top">
                    <span class="place-name">${trip.name}</span>
                    <span class="place-distance">${trip.points.length} pts</span>
                </div>
                <div class="trip-stats-row">
                    <span class="trip-pill"><strong>${distKm}</strong> km</span>
                    <span class="trip-pill"><strong>${durText}</strong></span>
                    <span class="trip-pill">Max <strong>${maxSpd}</strong> km/h</span>
                </div>
                <div class="place-actions">
                    <button onclick="replayTrip('${trip.id}')"><i class="material-icons">play_circle</i> Replay</button>
                    <button onclick="exportTripGPX('${trip.id}')"><i class="material-icons">download</i> GPX</button>
                    <button onclick="exportTripJSON('${trip.id}')"><i class="material-icons">code</i> JSON</button>
                    <button class="del-btn" onclick="deleteTrip('${trip.id}')"><i class="material-icons">delete</i></button>
                </div>
            </div>
        `;
    }).join('');
}

function clearReplay() {
    clearInterval(replayInterval);
    replayInterval = null;
    replayLayerGroup.clearLayers();
    replayBanner.classList.add('hidden');
}

window.replayTrip = function (id) {
    const trip = savedTrips.find(t => t.id === id);
    if (!trip || trip.points.length < 2) return;

    clearReplay();
    const latLngs = trip.points.map(p => [p.lat, p.lng]);

    // Draw full route & start/end markers
    const routeLine = L.polyline(latLngs, {
        color: '#10b981',
        weight: 4,
        opacity: 0.9
    }).addTo(replayLayerGroup);

    L.circleMarker(latLngs[0], { radius: 6, color: '#10b981', fillOpacity: 1 })
        .bindPopup('Start').addTo(replayLayerGroup);
    L.circleMarker(latLngs[latLngs.length - 1], { radius: 6, color: '#ef4444', fillOpacity: 1 })
        .bindPopup('Finish').addTo(replayLayerGroup);

    // Animated playback dot
    const runnerDot = L.circleMarker(latLngs[0], {
        radius: 8,
        color: '#ffffff',
        fillColor: '#3b82f6',
        fillOpacity: 1,
        weight: 2
    }).addTo(replayLayerGroup);

    map.fitBounds(routeLine.getBounds(), { padding: [50, 50] });
    replayTitle.textContent = `Replaying: ${trip.name}`;
    replayBanner.classList.remove('hidden');
    historyDrawer.classList.remove('open');

    let step = 0;
    const stepMs = Math.max(80, Math.min(400, Math.floor(4000 / latLngs.length)));
    replayInterval = setInterval(() => {
        step = (step + 1) % latLngs.length;
        runnerDot.setLatLng(latLngs[step]);
    }, stepMs);
};

function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}

window.exportTripJSON = function (id) {
    const trip = savedTrips.find(t => t.id === id);
    if (!trip) return;
    const safeName = trip.name.replace(/[^a-z0-9]/gi, '_').toLowerCase();
    downloadFile(`${safeName}.json`, JSON.stringify(trip, null, 2), 'application/json');
    showStatus('Exported trip as JSON.');
};

window.exportTripGPX = function (id) {
    const trip = savedTrips.find(t => t.id === id);
    if (!trip) return;

    const trkpts = trip.points.map(p => {
        const eleTag = p.alt !== null && p.alt !== undefined ? `<ele>${p.alt}</ele>` : '';
        return `      <trkpt lat="${p.lat}" lon="${p.lng}">${eleTag}<time>${p.time}</time></trkpt>`;
    }).join('\n');

    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="GeoTrack" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>${trip.name}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>`;

    const safeName = trip.name.replace(/[^a-z0-9]/gi, '_').toLowerCase();
    downloadFile(`${safeName}.gpx`, gpx, 'application/gpx+xml');
    showStatus('Exported trip as GPX.');
};

window.deleteTrip = function (id) {
    savedTrips = savedTrips.filter(t => t.id !== id);
    saveTripsToStorage();
    renderTripHistory();
};

// Drawer Events (close Places drawer if History opens, and vice versa)
btnHistory.addEventListener('click', () => {
    placesDrawer.classList.remove('open');
    renderTripHistory();
    historyDrawer.classList.toggle('open');
});

closeHistoryBtn.addEventListener('click', () => {
    historyDrawer.classList.remove('open');
});

btnClearReplay.addEventListener('click', () => {
    clearReplay();
    showStatus('Replay cleared.');
});

// Initialize Trip History on page load
renderTripHistory();