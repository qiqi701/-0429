#!/usr/bin/env python3
import hashlib
import os
import time
from pathlib import Path

import requests


DEFAULT_API_URL = "https://openapi.changdupingtai.com/novelsale/openapi"
DEFAULT_DISTRIBUTOR_ID = 1856708266066996
DEFAULT_DISTRIBUTORS = [
    {"distributor_id": 1856721182393427, "name": "慨朦小说 - 抖音"},
    {"distributor_id": 1856708266066996, "name": "慨朦小说 - 主管"},
    {"distributor_id": 1856721182393443, "name": "吨吾小说 - 抖音"},
    {"distributor_id": 1856708266068036, "name": "吨吾小说 - 主管"},
]


def load_env_file(env_path):
    path = Path(env_path)
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if not raw or raw.startswith("#") or "=" not in raw:
            continue
        key, value = raw.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def parse_distributors(value):
    if not value:
        return DEFAULT_DISTRIBUTORS
    result = []
    for item in value.split(","):
        chunk = item.strip()
        if not chunk or ":" not in chunk:
            continue
        dist_id, name = chunk.split(":", 1)
        try:
            result.append({"distributor_id": int(dist_id.strip()), "name": name.strip()})
        except ValueError:
            continue
    return result or DEFAULT_DISTRIBUTORS


class TomatoAPIClient:
    def __init__(self, api_url, secret_key, default_distributor_id, timeout=30):
        self.api_url = api_url.rstrip("/")
        self.secret_key = secret_key
        self.default_distributor_id = int(default_distributor_id)
        self.timeout = timeout

    @classmethod
    def from_env(cls, base_dir=None, timeout=30):
        base_path = Path(base_dir) if base_dir else Path(__file__).parent
        load_env_file(base_path / ".env")
        api_url = os.environ.get("TOMATO_API_URL", DEFAULT_API_URL)
        secret_key = os.environ.get("TOMATO_SECRET_KEY", "").strip()
        if not secret_key:
            raise RuntimeError(
                "缺少 TOMATO_SECRET_KEY。请在生产系统目录下的 .env 或环境变量中配置后再运行。"
            )
        distributor_id = int(os.environ.get("TOMATO_DISTRIBUTOR_ID", DEFAULT_DISTRIBUTOR_ID))
        return cls(api_url, secret_key, distributor_id, timeout=timeout)

    def sign(self, distributor_id, ts, params):
        params_sorted = dict(sorted(params.items()))
        params_value = "|".join([str(v) for _, v in params_sorted.items()]) + "|"
        param_str = f"{distributor_id}{self.secret_key}{ts}{params_value}"
        return hashlib.md5(param_str.encode("utf-8")).hexdigest()

    def get(self, endpoint, params, distributor_id=None, timeout=None):
        dist_id = int(distributor_id or self.default_distributor_id)
        ts = int(time.time())
        full_params = dict(params)
        full_params["distributor_id"] = dist_id
        full_params["ts"] = ts
        headers = {
            "header-ts": str(ts),
            "header-sign": self.sign(dist_id, ts, full_params),
        }
        resp = requests.get(
            f"{self.api_url}/{endpoint.lstrip('/')}",
            params=full_params,
            headers=headers,
            timeout=timeout or self.timeout,
        )
        return resp.json()
