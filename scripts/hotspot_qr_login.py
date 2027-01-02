#!/usr/bin/env python3
"""
本地桌面端 MediaCrawler 其余 6 平台 Playwright 有头辅助扫码脚本。
打开对应平台登录页，等待用户扫码（及顺手完成滑块验证），检测到登录关键 Cookie 后
通过 stdout 输出单行 JSON 并自动关闭浏览器。
"""
import argparse
import json
import sys
import time

PLATFORM_CONFIG = {
    "dy": {
        "url": "https://www.douyin.com/",
        "check": lambda names: ("sessionid" in names or "sessionid_ss" in names) and ("uid_tt" in names or "passport_csrf_token" in names),
    },
    "xhs": {
        "url": "https://www.xiaohongshu.com/explore",
        "check": lambda names: "web_session" in names and "a1" in names,
    },
    "ks": {
        "url": "https://www.kuaishou.com/",
        "check": lambda names: "passToken" in names or "userId" in names,
    },
    "wb": {
        "url": "https://weibo.com/login.php",
        "check": lambda names: "SUB" in names and "SUBP" in names,
    },
    "zhihu": {
        "url": "https://www.zhihu.com/signin",
        "check": lambda names: "z_c0" in names,
    },
    "tieba": {
        "url": "https://tieba.baidu.com/",
        "check": lambda names: "BDUSS" in names,
    },
}


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> int:
    parser = argparse.ArgumentParser(description="Playwright assisted QR login for MediaCrawler")
    parser.add_argument("--platform", required=True, choices=list(PLATFORM_CONFIG.keys()))
    parser.add_argument("--timeout", type=int, default=180)
    args = parser.parse_args()

    cfg = PLATFORM_CONFIG[args.platform]
    try:
        from playwright.sync_api import sync_playwright
    except Exception as exc:
        emit({"event": "error", "message": f"未检测到 Playwright：{exc}"})
        return 1

    deadline = time.time() + max(30, args.timeout)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=False)
            context = browser.new_context(viewport={"width": 1200, "height": 820})
            page = context.new_page()
            page.goto(cfg["url"], wait_until="domcontentloaded", timeout=30000)
            emit({"event": "opened"})

            while time.time() < deadline:
                if page.is_closed():
                    emit({"event": "cancelled"})
                    browser.close()
                    return 0
                cookies = context.cookies()
                names = {c.get("name", "") for c in cookies if c.get("value")}
                if cfg["check"](names):
                    cookie_str = "; ".join(
                        f"{c['name']}={c['value']}"
                        for c in cookies
                        if c.get("name") and c.get("value")
                    )
                    emit({"event": "confirmed", "cookie": cookie_str})
                    browser.close()
                    return 0
                time.sleep(1.0)

            emit({"event": "expired"})
            browser.close()
            return 0
    except Exception as exc:
        emit({"event": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
