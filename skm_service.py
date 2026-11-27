import json
import random
from typing import Any

import folium
import numpy as np
from branca.element import Element
from pyproj import Transformer
from shapely import transform as shp_transform
from shapely.geometry import LineString
from shapely.ops import unary_union

CENTER = [36.5, 127.8]
DEFAULT_SKM_RADIUS = 3000

ESRI_TILE_URL = (
    "https://server.arcgisonline.com/ArcGIS/rest/services/"
    "World_Street_Map/MapServer/tile/{z}/{y}/{x}"
)
ESRI_TILE_ATTR = "Tiles © Esri — Sources: Esri, HERE, Garmin, USGS"

RAILWAYS: dict[str, list[list[float]]] = {
    "경부선": [
        [37.5563, 126.9723],
        [37.4981, 127.0276],
        [36.9908, 127.0933],
        [36.8151, 127.1139],
        [36.3325, 127.4342],
        [35.8714, 128.6014],
        [35.1796, 129.0756],
    ],
    "호남선": [
        [36.3325, 127.4342],
        [35.8242, 127.1480],
        [35.1547, 126.9100],
        [34.8118, 126.3922],
    ],
    "전라선": [
        [35.8242, 127.1480],
        [35.0159, 127.4870],
        [34.7604, 127.6622],
    ],
    "중앙선": [
        [37.5563, 126.9723],
        [37.4910, 127.4870],
        [37.5660, 128.7270],
        [36.8057, 128.6240],
    ],
    "강릉선": [
        [37.5563, 126.9723],
        [37.7519, 128.8761],
        [37.7640, 128.8990],
    ],
}

to_projected = Transformer.from_crs("EPSG:4326", "EPSG:5179", always_xy=True)
to_geographic = Transformer.from_crs("EPSG:5179", "EPSG:4326", always_xy=True)


def project_geometry(geometry):
    """Transform geometry from EPSG:4326 (lon, lat) to EPSG:5179 (meters)."""
    return shp_transform(geometry, to_projected.transform, interleaved=False)


def geographic_geometry(geometry):
    """Transform geometry from EPSG:5179 (meters) to EPSG:4326 (lon, lat)."""
    return shp_transform(geometry, to_geographic.transform, interleaved=False)


def _empty_feature_collection() -> dict[str, Any]:
    return {"type": "FeatureCollection", "features": []}


def _geometry_to_feature_collection(geometry, name: str) -> dict[str, Any]:
    if geometry is None or geometry.is_empty:
        return _empty_feature_collection()
    geo_geom = geographic_geometry(geometry)
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"name": name},
                "geometry": geo_geom.__geo_interface__,
            }
        ],
    }


def compute_skm_analysis(radius_m: int = DEFAULT_SKM_RADIUS) -> dict[str, Any]:
    """Compute SKM buffer, overlap, and non-overlap GeoJSON layers and area metrics."""
    radius_m = max(500, min(int(radius_m), 20000))

    rail_geometries = [
        LineString([(lon, lat) for lat, lon in coords])
        for coords in RAILWAYS.values()
    ]
    projected_lines = [project_geometry(line) for line in rail_geometries]
    buffers = [line.buffer(radius_m) for line in projected_lines]

    total_area = unary_union(buffers)

    overlap_parts = []
    for i in range(len(buffers)):
        for j in range(i + 1, len(buffers)):
            intersection = buffers[i].intersection(buffers[j])
            if not intersection.is_empty:
                overlap_parts.append(intersection)

    if overlap_parts:
        overlap_area = unary_union(overlap_parts)
    else:
        overlap_area = total_area.difference(total_area)

    non_overlap_area = total_area.difference(overlap_area)

    total_km2 = round(total_area.area / 1_000_000, 2)
    overlap_km2 = round(overlap_area.area / 1_000_000, 2)
    non_overlap_km2 = round(non_overlap_area.area / 1_000_000, 2)
    overlap_ratio = round((overlap_km2 / total_km2) * 100, 1) if total_km2 > 0 else 0.0

    return {
        "radius_m": radius_m,
        "non_overlap_geojson": _geometry_to_feature_collection(
            non_overlap_area, "SKM 비중첩 영역"
        ),
        "overlap_geojson": _geometry_to_feature_collection(
            overlap_area, "SKM 중첩 영역"
        ),
        "stats": {
            "total_km2": total_km2,
            "overlap_km2": overlap_km2,
            "non_overlap_km2": non_overlap_km2,
            "overlap_ratio_pct": overlap_ratio,
        },
    }


def interpolate_route(route: list[list[float]], progress: float) -> list[float]:
    """Interpolate a [lat, lon] position along a route for progress in [0, 1]."""
    lengths = [
        float(np.linalg.norm(np.array(route[i + 1]) - np.array(route[i])))
        for i in range(len(route) - 1)
    ]
    total_length = sum(lengths)
    if total_length == 0:
        return route[0]

    target = max(0.0, min(1.0, progress)) * total_length
    accumulated = 0.0

    for i, length in enumerate(lengths):
        if length > 0 and accumulated + length >= target:
            ratio = (target - accumulated) / length
            lat = route[i][0] * (1 - ratio) + route[i + 1][0] * ratio
            lon = route[i][1] * (1 - ratio) + route[i + 1][1] * ratio
            return [lat, lon]
        accumulated += length

    return route[-1]


def generate_initial_trains() -> list[dict[str, Any]]:
    """Generate deterministic dummy train records matching the base simulation."""
    rng = random.Random(42)
    trains: list[dict[str, Any]] = []

    for i, (name, coords) in enumerate(RAILWAYS.items()):
        for j in range(2):
            progress = rng.uniform(0.1, 0.9)
            speed = rng.uniform(0.0003, 0.001)
            trains.append(
                {
                    "id": f"TRAIN-{i + 1}{j + 1:02d}",
                    "name": name,
                    "route": coords,
                    "progress": progress,
                    "speed": speed,
                    "position": interpolate_route(coords, progress),
                }
            )

    return trains


def get_network_payload(radius_m: int = DEFAULT_SKM_RADIUS) -> dict[str, Any]:
    """Build complete JSON payload for the responsive web UI."""
    skm = compute_skm_analysis(radius_m)
    trains = generate_initial_trains()

    railway_items = []
    all_coords = []
    for name, coords in RAILWAYS.items():
        line = LineString([(lon, lat) for lat, lon in coords])
        length_km = round(project_geometry(line).length / 1000, 1)
        railway_items.append(
            {
                "name": name,
                "coords": coords,
                "start": coords[0],
                "end": coords[-1],
                "length_km": length_km,
                "station_count": len(coords),
            }
        )
        all_coords.extend(coords)

    return {
        "center": CENTER,
        "tile": {"url": ESRI_TILE_URL, "attr": ESRI_TILE_ATTR},
        "railways": railway_items,
        "bounds": all_coords,
        "trains": trains,
        "skm": skm,
    }


def build_folium_html(radius_m: int = DEFAULT_SKM_RADIUS) -> str:
    """Generate standalone Folium HTML map with smooth continuous train animation."""
    radius_m = max(500, min(int(radius_m), 20000))
    fmap = folium.Map(
        location=CENTER,
        zoom_start=7,
        tiles=None,
        control_scale=True,
    )

    folium.TileLayer(
        tiles=ESRI_TILE_URL,
        attr=ESRI_TILE_ATTR,
        name="기본 지도",
        overlay=False,
        control=True,
    ).add_to(fmap)

    rail_group = folium.FeatureGroup(name="철도 노선", show=True)
    rail_geometries = []

    for name, coords in RAILWAYS.items():
        line = LineString([(lon, lat) for lat, lon in coords])
        rail_geometries.append(line)

        folium.PolyLine(
            coords,
            color="#222222",
            weight=4,
            opacity=0.9,
            tooltip=f"철도 노선: {name}",
        ).add_to(rail_group)

        folium.CircleMarker(
            location=coords[0],
            radius=5,
            color="#222222",
            fill=True,
            fill_color="#ffffff",
            fill_opacity=1,
            tooltip=f"{name} 시작역",
        ).add_to(rail_group)

        folium.CircleMarker(
            location=coords[-1],
            radius=5,
            color="#222222",
            fill=True,
            fill_color="#ffcc00",
            fill_opacity=1,
            tooltip=f"{name} 종점역",
        ).add_to(rail_group)

    rail_group.add_to(fmap)

    projected_lines = [project_geometry(line) for line in rail_geometries]
    buffers = [line.buffer(radius_m) for line in projected_lines]
    total_area = unary_union(buffers)

    overlap_parts = []
    for i in range(len(buffers)):
        for j in range(i + 1, len(buffers)):
            intersection = buffers[i].intersection(buffers[j])
            if not intersection.is_empty:
                overlap_parts.append(intersection)

    overlap_area = (
        unary_union(overlap_parts)
        if overlap_parts
        else total_area.difference(total_area)
    )
    non_overlap_area = total_area.difference(overlap_area)

    def add_polygon_layer(geometry, color: str, name: str, opacity: float):
        if geometry.is_empty:
            return None
        geo_geometry = geographic_geometry(geometry)
        return folium.GeoJson(
            geo_geometry.__geo_interface__,
            name=name,
            style_function=lambda _feature, c=color, o=opacity: {
                "fillColor": c,
                "color": c,
                "weight": 1.5,
                "fillOpacity": o,
                "opacity": 0.8,
            },
            highlight_function=lambda _feature: {
                "weight": 3,
                "fillOpacity": 0.55,
            },
            tooltip=name,
        )

    non_overlap_group = folium.FeatureGroup(name="SKM 비중첩 영역", show=True)
    non_overlap_layer = add_polygon_layer(
        non_overlap_area, "#1677FF", "SKM 비중첩 영역", 0.35
    )
    if non_overlap_layer is not None:
        non_overlap_layer.add_to(non_overlap_group)
    non_overlap_group.add_to(fmap)

    overlap_group = folium.FeatureGroup(name="SKM 중첩 영역", show=True)
    overlap_layer = add_polygon_layer(
        overlap_area, "#FF2222", "SKM 중첩 영역", 0.45
    )
    if overlap_layer is not None:
        overlap_layer.add_to(overlap_group)
    overlap_group.add_to(fmap)

    train_group = folium.FeatureGroup(name="기차 위치", show=True)
    train_group.add_to(fmap)

    trains = generate_initial_trains()
    train_json = json.dumps(trains, ensure_ascii=False)

    javascript = """
    <script>
    var trainData = __TRAIN_DATA__;
    var trainLayer = __TRAIN_LAYER__;
    var trainMarkers = [];

    function getTrainPosition(route, progress) {
        var lengths = [];
        for (var i = 0; i < route.length - 1; i++) {
            var latDiff = route[i+1][0] - route[i][0];
            var lonDiff = route[i+1][1] - route[i][1];
            lengths.push(Math.sqrt(latDiff*latDiff + lonDiff*lonDiff));
        }
        var total = lengths.reduce(function(a, b) { return a + b; }, 0);
        var target = progress * total;
        var accumulated = 0;
        for (var i = 0; i < lengths.length; i++) {
            if (accumulated + lengths[i] >= target) {
                var ratio = (target - accumulated) / lengths[i];
                var lat = route[i][0] * (1 - ratio) + route[i+1][0] * ratio;
                var lon = route[i][1] * (1 - ratio) + route[i+1][1] * ratio;
                return [lat, lon];
            }
            accumulated += lengths[i];
        }
        return route[route.length - 1];
    }

    trainData.forEach(function(train) {
        var position = getTrainPosition(train.route, train.progress);
        var icon = L.divIcon({
            html: '<div style="font-size:24px;">🚆</div>',
            className: '',
            iconSize: [28, 28],
            iconAnchor: [14, 14]
        });
        var marker = L.marker(position, {icon: icon});
        marker.bindPopup(
            '<b>열차 운행 정보</b><hr>' +
            '열차 번호: ' + train.id + '<br>' +
            '노선: ' + train.name + '<br>' +
            '상태: 운행 중'
        );
        marker.addTo(trainLayer);
        trainMarkers.push(marker);
    });

    var lastTs = performance.now();
    function tick(now) {
        var dt = Math.min((now - lastTs) / 1000, 0.1);
        lastTs = now;
        var elapsed = now / 1000;
        trainData.forEach(function(train, index) {
            var factor = 0.85 + 0.3 * Math.sin(elapsed * 0.7 + index);
            train.progress += train.speed * 5 * factor * dt;
            if (train.progress >= 1) {
                train.progress = 1;
                train.speed = -Math.abs(train.speed);
            } else if (train.progress <= 0) {
                train.progress = 0;
                train.speed = Math.abs(train.speed);
            }
            trainMarkers[index].setLatLng(getTrainPosition(train.route, train.progress));
        });
        requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
    </script>
    """
    javascript = javascript.replace("__TRAIN_DATA__", train_json).replace(
        "__TRAIN_LAYER__", train_group.get_name()
    )
    fmap.get_root().html.add_child(Element(javascript))

    folium.LayerControl(position="topright", collapsed=False).add_to(fmap)

    all_coords = [coord for coords in RAILWAYS.values() for coord in coords]
    fmap.fit_bounds(all_coords)

    return fmap.get_root().render()
