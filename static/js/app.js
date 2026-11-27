(function () {
  "use strict";

  const state = {
    map: null,
    railGroup: null,
    nonOverlapGroup: null,
    overlapGroup: null,
    trainGroup: null,
    bounds: null,
    trains: [],
    trainMarkers: [],
    trainListCards: [],
    isPlaying: true,
    speedMultiplier: 10,
    radiusM: (window.APP_CONFIG && window.APP_CONFIG.defaultRadius) || 3000,
    followedTrainId: null,
    lastFrameTs: null,
    lastUiSyncTs: 0,
    radiusFetchTimer: null,
  };

  // DOM References
  const elStatusPill = document.getElementById("sim-status-pill");
  const elPlayPause = document.getElementById("btn-play-pause");
  const elResetSim = document.getElementById("btn-reset-sim");
  const elSpeedSlider = document.getElementById("speed-slider");
  const elSpeedText = document.getElementById("speed-value-text");
  const elBadgeSpeed = document.getElementById("badge-speed");
  const elRadiusSlider = document.getElementById("radius-slider");
  const elRadiusText = document.getElementById("radius-value-text");
  const elBadgeRadius = document.getElementById("badge-radius");
  const elLegendRadius = document.getElementById("legend-radius");
  const elTrainList = document.getElementById("train-list");
  const elBtnFitBounds = document.getElementById("btn-fit-bounds");
  const elBtnDownload = document.getElementById("btn-download-folium");
  const elBtnDownloadMobile = document.getElementById("btn-download-folium-mobile");
  const elFollowBanner = document.getElementById("follow-banner");
  const elFollowBannerText = document.getElementById("follow-banner-text");
  const elBtnStopFollow = document.getElementById("btn-stop-follow");
  const elBtnUnfollow = document.getElementById("btn-unfollow");

  // Mobile Drawer Controls
  const elPanel = document.getElementById("control-panel");
  const elBackdrop = document.getElementById("panel-backdrop");
  const elBtnTogglePanel = document.getElementById("btn-toggle-panel");
  const elBtnClosePanel = document.getElementById("btn-close-panel");

  // Legend Collapse (auto-collapse on small mobile viewports)
  const elLegend = document.getElementById("map-legend");
  const elBtnLegendToggle = document.getElementById("btn-legend-toggle");

  function setPanelOpen(open) {
    elPanel.classList.toggle("is-open", open);
    elBackdrop.hidden = !open;
    elBtnTogglePanel.setAttribute("aria-expanded", String(open));
  }

  function initResponsiveChrome() {
    elBtnTogglePanel.addEventListener("click", () => {
      const next = !elPanel.classList.contains("is-open");
      setPanelOpen(next);
    });
    elBtnClosePanel.addEventListener("click", () => setPanelOpen(false));
    elBackdrop.addEventListener("click", () => setPanelOpen(false));

    if (window.innerWidth <= 640) {
      elLegend.classList.add("is-collapsed");
      elBtnLegendToggle.setAttribute("aria-expanded", "false");
    }

    elBtnLegendToggle.addEventListener("click", () => {
      const collapsed = elLegend.classList.toggle("is-collapsed");
      elBtnLegendToggle.setAttribute("aria-expanded", String(!collapsed));
    });
  }

  // Route interpolation (continuous along polyline)
  function getTrainPosition(route, progress) {
    const lengths = [];
    for (let i = 0; i < route.length - 1; i++) {
      const latDiff = route[i + 1][0] - route[i][0];
      const lonDiff = route[i + 1][1] - route[i][1];
      lengths.push(Math.sqrt(latDiff * latDiff + lonDiff * lonDiff));
    }

    const total = lengths.reduce((a, b) => a + b, 0);
    if (total === 0) return route[0];

    const clamped = Math.max(0, Math.min(1, progress));
    const target = clamped * total;
    let accumulated = 0;

    for (let i = 0; i < lengths.length; i++) {
      const segLen = lengths[i];
      if (segLen > 0 && accumulated + segLen >= target) {
        const ratio = (target - accumulated) / segLen;
        const lat = route[i][0] * (1 - ratio) + route[i + 1][0] * ratio;
        const lon = route[i][1] * (1 - ratio) + route[i + 1][1] * ratio;
        return [lat, lon];
      }
      accumulated += segLen;
    }

    return route[route.length - 1];
  }

  function formatDirection(speed) {
    return speed >= 0 ? "하행 ▶" : "◀ 상행";
  }

  function buildTrainPopupHtml(train, pos) {
    const pct = (train.progress * 100).toFixed(1);
    const dir = formatDirection(train.speed);
    const status = state.isPlaying ? "연속 운행 중" : "일시정지";
    return (
      `<div style="min-width:175px;font-size:12.5px;line-height:1.5;">` +
      `<strong style="font-size:13.5px;">🚆 열차 운행 정보</strong><hr style="margin:6px 0;border:none;border-top:1px solid #e2e8f0;">` +
      `열차 번호: <b>${train.id}</b><br>` +
      `노선: <b>${train.name}</b><br>` +
      `진행 방향: <b>${dir}</b><br>` +
      `노선 진행률: <b>${pct}%</b><br>` +
      `현재 좌표: ${pos[0].toFixed(4)}, ${pos[1].toFixed(4)}<br>` +
      `상태: <span style="color:#1677ff;font-weight:600;">${status}</span>` +
      `</div>`
    );
  }

  function renderSkmLayers(skm) {
    state.nonOverlapGroup.clearLayers();
    state.overlapGroup.clearLayers();

    if (skm.non_overlap_geojson && skm.non_overlap_geojson.features.length > 0) {
      L.geoJSON(skm.non_overlap_geojson, {
        style: () => ({
          fillColor: "#1677FF",
          color: "#1677FF",
          weight: 1.5,
          fillOpacity: 0.35,
          opacity: 0.8,
        }),
        onEachFeature: (feature, layer) => {
          layer.bindTooltip(feature.properties.name || "SKM 비중첩 영역");
          layer.on({
            mouseover: (e) => e.target.setStyle({ weight: 3, fillOpacity: 0.55 }),
            mouseout: (e) => e.target.setStyle({ weight: 1.5, fillOpacity: 0.35 }),
          });
        },
      }).addTo(state.nonOverlapGroup);
    }

    if (skm.overlap_geojson && skm.overlap_geojson.features.length > 0) {
      L.geoJSON(skm.overlap_geojson, {
        style: () => ({
          fillColor: "#FF2222",
          color: "#FF2222",
          weight: 1.5,
          fillOpacity: 0.45,
          opacity: 0.8,
        }),
        onEachFeature: (feature, layer) => {
          layer.bindTooltip(feature.properties.name || "SKM 중첩 영역");
          layer.on({
            mouseover: (e) => e.target.setStyle({ weight: 3, fillOpacity: 0.65 }),
            mouseout: (e) => e.target.setStyle({ weight: 1.5, fillOpacity: 0.45 }),
          });
        },
      }).addTo(state.overlapGroup);
    }

    // Update SKM stats
    const stats = skm.stats;
    document.getElementById("stat-nonoverlap-area").textContent = `${stats.non_overlap_km2.toLocaleString()} km²`;
    document.getElementById("stat-overlap-area").textContent = `${stats.overlap_km2.toLocaleString()} km²`;
    document.getElementById("stat-total-area").textContent = `${stats.total_km2.toLocaleString()} km²`;
    document.getElementById("stat-overlap-ratio").textContent = `${stats.overlap_ratio_pct}%`;
    document.getElementById("overlap-ratio-bar").style.width = `${Math.min(100, stats.overlap_ratio_pct)}%`;

    const formattedRadius = `${skm.radius_m.toLocaleString()}m`;
    elBadgeRadius.textContent = `반경 ${formattedRadius}`;
    elLegendRadius.textContent = formattedRadius;
    elRadiusText.textContent = `${skm.radius_m.toLocaleString()} m`;

    const downloadHref = `/download/folium?radius=${skm.radius_m}`;
    if (elBtnDownload) elBtnDownload.href = downloadHref;
    if (elBtnDownloadMobile) elBtnDownloadMobile.href = downloadHref;
  }

  function renderRailways(railways) {
    state.railGroup.clearLayers();

    railways.forEach((line) => {
      L.polyline(line.coords, {
        color: "#222222",
        weight: 4,
        opacity: 0.9,
      })
        .bindTooltip(`철도 노선: ${line.name} (${line.length_km} km)`)
        .addTo(state.railGroup);

      L.circleMarker(line.start, {
        radius: 5,
        color: "#222222",
        weight: 2,
        fill: true,
        fillColor: "#ffffff",
        fillOpacity: 1,
      })
        .bindTooltip(`${line.name} 시작역`)
        .addTo(state.railGroup);

      L.circleMarker(line.end, {
        radius: 5,
        color: "#222222",
        weight: 2,
        fill: true,
        fillColor: "#ffcc00",
        fillOpacity: 1,
      })
        .bindTooltip(`${line.name} 종점역`)
        .addTo(state.railGroup);
    });

    document.getElementById("stat-rail-count").textContent = `${railways.length}개 노선`;
  }

  function setFollowedTrain(trainId) {
    state.followedTrainId = trainId;
    const active = Boolean(trainId);
    elFollowBanner.hidden = !active;
    elBtnUnfollow.hidden = !active;

    if (active) {
      elFollowBannerText.textContent = `🎯 ${trainId} 열차 실시간 추적 중`;
    }

    state.trainListCards.forEach((card, idx) => {
      const t = state.trains[idx];
      card.classList.toggle("is-followed", t && t.id === trainId);
    });
  }

  function renderTrains(trains) {
    state.trainGroup.clearLayers();
    state.trains = trains.map((t) => ({
      ...t,
      initialProgress: t.progress,
      initialSpeed: t.speed,
    }));
    state.trainMarkers = [];
    state.trainListCards = [];
    elTrainList.innerHTML = "";

    state.trains.forEach((train, index) => {
      const pos = getTrainPosition(train.route, train.progress);
      const icon = L.divIcon({
        html:
          `<div class="train-marker-wrapper">` +
          `<div class="train-marker-icon">🚆</div>` +
          `<div class="train-marker-label">${train.id}</div>` +
          `</div>`,
        className: "",
        iconSize: [70, 46],
        iconAnchor: [35, 16],
      });

      const marker = L.marker(pos, { icon, zIndexOffset: 500 });
      marker.bindPopup(buildTrainPopupHtml(train, pos));
      marker.on("click", () => {
        setFollowedTrain(train.id);
      });
      marker.addTo(state.trainGroup);
      state.trainMarkers.push(marker);

      // Build sidebar train card
      const card = document.createElement("div");
      card.className = "train-item";
      card.innerHTML = `
        <div class="train-row-top">
          <span class="train-id">🚆 ${train.id}</span>
          <span class="train-route-badge">${train.name}</span>
        </div>
        <div class="train-row-meta">
          <span class="train-dir">${formatDirection(train.speed)}</span>
          <span class="train-pct">${(train.progress * 100).toFixed(1)}%</span>
        </div>
        <div class="train-progress-track">
          <div class="train-progress-fill" style="width: ${(train.progress * 100).toFixed(1)}%"></div>
        </div>
      `;

      card.addEventListener("click", () => {
        const currentPos = getTrainPosition(train.route, train.progress);
        setFollowedTrain(train.id);
        state.map.setView(currentPos, Math.max(state.map.getZoom(), 9), { animate: true });
        state.trainMarkers[index].openPopup();
        if (window.innerWidth <= 960) {
          setPanelOpen(false);
        }
      });

      elTrainList.appendChild(card);
      state.trainListCards.push(card);
    });

    document.getElementById("stat-train-count").textContent = `${state.trains.length}편성`;
  }

  function updatePlayPauseUI() {
    if (state.isPlaying) {
      elPlayPause.textContent = "⏸ 일시정지";
      elStatusPill.classList.remove("is-paused");
      elStatusPill.classList.add("is-running");
      elStatusPill.querySelector(".status-label").textContent = "연속 운행 중";
    } else {
      elPlayPause.textContent = "▶ 운행 재개";
      elStatusPill.classList.remove("is-running");
      elStatusPill.classList.add("is-paused");
      elStatusPill.querySelector(".status-label").textContent = "일시정지";
    }
  }

  // 60fps continuous animation loop
  function animationLoop(now) {
    if (state.lastFrameTs === null) {
      state.lastFrameTs = now;
    }
    const dt = Math.min((now - state.lastFrameTs) / 1000, 0.1);
    state.lastFrameTs = now;

    if (state.isPlaying && state.trains.length > 0) {
      const elapsedSec = now / 1000;

      state.trains.forEach((train, index) => {
        // Smooth oscillation instead of frame-by-frame random jitter
        const smoothFactor = 0.85 + 0.3 * Math.sin(elapsedSec * 0.7 + index * 1.3);
        train.progress += train.speed * state.speedMultiplier * smoothFactor * dt;

        if (train.progress >= 1) {
          train.progress = 1;
          train.speed = -Math.abs(train.speed);
        } else if (train.progress <= 0) {
          train.progress = 0;
          train.speed = Math.abs(train.speed);
        }

        const newPos = getTrainPosition(train.route, train.progress);
        const marker = state.trainMarkers[index];
        marker.setLatLng(newPos);

        if (marker.isPopupOpen()) {
          marker.setPopupContent(buildTrainPopupHtml(train, newPos));
        }

        if (state.followedTrainId === train.id) {
          state.map.panTo(newPos, { animate: false });
        }
      });

      // Throttle sidebar DOM updates to ~10fps for crisp smoothness & low overhead
      if (now - state.lastUiSyncTs > 100) {
        state.lastUiSyncTs = now;
        state.trains.forEach((train, index) => {
          const card = state.trainListCards[index];
          if (!card) return;
          const pctStr = `${(train.progress * 100).toFixed(1)}%`;
          card.querySelector(".train-dir").textContent = formatDirection(train.speed);
          card.querySelector(".train-pct").textContent = pctStr;
          card.querySelector(".train-progress-fill").style.width = pctStr;
        });
      }
    }

    requestAnimationFrame(animationLoop);
  }

  function bindControls() {
    elPlayPause.addEventListener("click", () => {
      state.isPlaying = !state.isPlaying;
      updatePlayPauseUI();
    });

    elResetSim.addEventListener("click", () => {
      state.trains.forEach((train, index) => {
        train.progress = train.initialProgress;
        train.speed = train.initialSpeed;
        const pos = getTrainPosition(train.route, train.progress);
        state.trainMarkers[index].setLatLng(pos);
      });
      state.lastUiSyncTs = 0;
    });

    elSpeedSlider.addEventListener("input", (e) => {
      state.speedMultiplier = Number(e.target.value);
      elBadgeSpeed.textContent = `${state.speedMultiplier}x`;
      elSpeedText.textContent = `${state.speedMultiplier}배속 (60fps 연속)`;
    });

    elRadiusSlider.addEventListener("input", (e) => {
      const nextRadius = Number(e.target.value);
      state.radiusM = nextRadius;
      elRadiusText.textContent = `${nextRadius.toLocaleString()} m`;

      clearTimeout(state.radiusFetchTimer);
      state.radiusFetchTimer = setTimeout(async () => {
        try {
          const res = await fetch(`/api/skm?radius=${nextRadius}`);
          if (!res.ok) return;
          const skm = await res.json();
          renderSkmLayers(skm);
        } catch (err) {
          console.error("SKM 반경 재계산 실패:", err);
        }
      }, 180);
    });

    // Layer visibility toggles
    const toggleBindings = [
      ["layer-railways", () => state.railGroup],
      ["layer-non-overlap", () => state.nonOverlapGroup],
      ["layer-overlap", () => state.overlapGroup],
      ["layer-trains", () => state.trainGroup],
    ];

    toggleBindings.forEach(([id, getGroup]) => {
      const el = document.getElementById(id);
      el.addEventListener("change", () => {
        const group = getGroup();
        if (!group) return;
        if (el.checked) {
          group.addTo(state.map);
        } else {
          state.map.removeLayer(group);
        }
      });
    });

    elBtnFitBounds.addEventListener("click", () => {
      setFollowedTrain(null);
      if (state.bounds && state.bounds.length > 0) {
        state.map.fitBounds(state.bounds, { padding: [30, 30] });
      }
    });

    elBtnStopFollow.addEventListener("click", () => setFollowedTrain(null));
    elBtnUnfollow.addEventListener("click", () => setFollowedTrain(null));
  }

  async function initMapAndData() {
    initResponsiveChrome();

    const response = await fetch(`/api/network?radius=${state.radiusM}`);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = await response.json();

    state.map = L.map("map", {
      center: payload.center,
      zoom: 7,
      zoomControl: true,
    });

    L.control.scale({ imperial: false, metric: true }).addTo(state.map);

    L.tileLayer(payload.tile.url, {
      attribution: payload.tile.attr,
      maxZoom: 19,
    }).addTo(state.map);

    state.nonOverlapGroup = L.layerGroup().addTo(state.map);
    state.overlapGroup = L.layerGroup().addTo(state.map);
    state.railGroup = L.layerGroup().addTo(state.map);
    state.trainGroup = L.layerGroup().addTo(state.map);

    state.bounds = payload.bounds;
    renderSkmLayers(payload.skm);
    renderRailways(payload.railways);
    renderTrains(payload.trains);

    if (state.bounds && state.bounds.length > 0) {
      state.map.fitBounds(state.bounds, { padding: [30, 30] });
    }

    bindControls();
    updatePlayPauseUI();
    requestAnimationFrame(animationLoop);
  }

  initMapAndData().catch((err) => {
    console.error("초기화 오류:", err);
    elTrainList.innerHTML = `<p class="muted-text">데이터를 불러오지 못했습니다: ${err.message}</p>`;
  });
})();
