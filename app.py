from flask import Flask, Response, jsonify, render_template, request

from skm_service import (
    DEFAULT_SKM_RADIUS,
    build_folium_html,
    compute_skm_analysis,
    get_network_payload,
)

app = Flask(__name__)


def _parse_radius(raw_value: str | None) -> int:
    if raw_value is None:
        return DEFAULT_SKM_RADIUS
    try:
        return max(500, min(int(raw_value), 20000))
    except ValueError:
        return DEFAULT_SKM_RADIUS


@app.route("/")
def index():
    """Render the responsive railway SKM simulation web app."""
    return render_template("index.html", default_radius=DEFAULT_SKM_RADIUS)


@app.route("/api/network")
def api_network():
    """Return initial railways, SKM GeoJSON polygons, and trains payload."""
    radius = _parse_radius(request.args.get("radius"))
    return jsonify(get_network_payload(radius))


@app.route("/api/skm")
def api_skm():
    """Recalculate SKM overlap and non-overlap polygons for a given buffer radius."""
    radius = _parse_radius(request.args.get("radius"))
    return jsonify(compute_skm_analysis(radius))


@app.route("/download/folium")
def download_folium():
    """Download standalone Folium HTML map matching the base script."""
    radius = _parse_radius(request.args.get("radius"))
    html_content = build_folium_html(radius)
    return Response(
        html_content,
        mimetype="text/html; charset=utf-8",
        headers={
            "Content-Disposition": "attachment; filename=korea_railway_skm_map.html"
        },
    )


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=True)
