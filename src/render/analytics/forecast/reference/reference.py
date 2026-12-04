"""Reference numbers for src/render/analytics/forecast/*.test.ts.

Run once by hand; the tests carry the output and never call Python:

    python -m venv venv && venv/bin/pip install statsmodels scikit-learn
    venv/bin/python src/render/analytics/forecast/reference/reference.py > out.json

Forecasts: statsmodels ETSModel (additive errors, heuristic initial states), fitted by
maximum likelihood, then smoothed again with the fitted parameters. Clusters: scikit-learn
KMeans on z-scores, with the Calinski-Harabasz index for each k.
"""

import json
import math
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.metrics import calinski_harabasz_score
from statsmodels.tsa.exponential_smoothing.ets import ETSModel
from statsmodels.tsa.exponential_smoothing.initialization import _initialization_heuristic

warnings.filterwarnings("ignore")
ROOT = Path(__file__).resolve().parents[5]
orders = pd.read_csv(ROOT / "fixtures" / "orders.csv")


def monthly_sales():
    orders["month"] = orders.order_date.str[:7]
    return [round(v, 2) for v in orders.groupby("month").sales.sum().tolist()]


def synthetic_monthly():
    # 48 months: a trend, a yearly wave and fixed wiggles. Written out so the test can
    # build the same series.
    return [
        round(
            200
            + 1.5 * t
            + 30 * math.sin(2 * math.pi * t / 12)
            + 12 * math.cos(4 * math.pi * t / 12)
            + ((t * 37) % 11 - 5),
            6,
        )
        for t in range(48)
    ]


def synthetic_quarterly():
    # 20 quarters with a season that grows with the level
    factors = [0.8, 1.1, 1.3, 0.8]
    return [round((100 + 4 * t) * factors[t % 4] + ((t * 13) % 7 - 3), 6) for t in range(20)]


MODELS = [
    (None, None),
    ("add", None),
    (None, "add"),
    ("add", "add"),
    (None, "mul"),
    ("add", "mul"),
]


def short(trend, season):
    letter = {None: "N", "add": "A", "mul": "M"}
    return "A" + letter[trend] + letter[season]


def ets(y, period, steps):
    # A Series, so get_prediction can label its rows
    y = pd.Series(np.asarray(y, dtype=float))
    out = {}
    for trend, season in MODELS:
        if season and len(y) < max(2 * period, 10 + 2 * (period // 2)):
            continue
        model = ETSModel(
            y,
            error="add",
            trend=trend,
            seasonal=season,
            seasonal_periods=period if season else None,
            initialization_method="heuristic",
        )
        fit = model.fit(disp=False, maxiter=10000)
        level, slope, seasonal = _initialization_heuristic(
            y.values, trend=trend, seasonal=season, seasonal_periods=period if season else None
        )
        names = model.param_names
        params = dict(zip(names, fit.params.tolist()))
        entry = {
            "alpha": params["smoothing_level"],
            "beta": params.get("smoothing_trend", 0.0),
            "gamma": params.get("smoothing_seasonal", 0.0),
            "initialLevel": float(level),
            "initialTrend": float(slope) if slope is not None else 0.0,
            "initialSeason": [float(s) for s in seasonal] if seasonal is not None else [],
            "sse": float(np.sum(fit.resid**2)),
            "logLik": float(fit.llf),
            "aic": float(fit.aic),
            "fitted": [float(v) for v in fit.fittedvalues],
            "forecast": [float(v) for v in fit.forecast(steps)],
        }
        # Analytic intervals exist for the linear models only (statsmodels simulates the
        # others)
        if season != "mul":
            for level_name, alpha in (("pi95", 0.05), ("pi90", 0.10)):
                frame = fit.get_prediction(start=len(y), end=len(y) + steps - 1).summary_frame(
                    alpha=alpha
                )
                entry[level_name] = {
                    "low": [float(v) for v in frame.pi_lower],
                    "high": [float(v) for v in frame.pi_upper],
                }
        out[short(trend, season)] = entry
    return out


def clusters(points):
    x = np.asarray(points, dtype=float)
    z = (x - x.mean(axis=0)) / x.std(axis=0)
    result = {"ch": {}, "labels": {}, "inertia": {}}
    for k in range(2, min(15, len(x) - 1) + 1):
        km = KMeans(n_clusters=k, n_init=200, random_state=0).fit(z)
        result["ch"][k] = float(calinski_harabasz_score(z, km.labels_))
        result["labels"][k] = km.labels_.tolist()
        result["inertia"][k] = float(km.inertia_)
    best = max(result["ch"], key=lambda k: result["ch"][k])
    result["best"] = best
    return result


def customers():
    per = orders.groupby("customer_name")[["sales", "profit"]].sum().sort_index()
    return {
        "names": per.index.tolist(),
        "points": [[round(s, 2), round(p, 2)] for s, p in per.values.tolist()],
    }


if __name__ == "__main__":
    sales = monthly_sales()
    cust = customers()
    print(
        json.dumps(
            {
                "orders": {"values": sales, "ets": ets(sales, 12, 12)},
                "monthly": {"values": synthetic_monthly(), "ets": ets(synthetic_monthly(), 12, 12)},
                "quarterly": {
                    "values": synthetic_quarterly(),
                    "ets": ets(synthetic_quarterly(), 4, 8),
                },
                "customers": {**cust, "kmeans": clusters(cust["points"])},
            }
        )
    )
