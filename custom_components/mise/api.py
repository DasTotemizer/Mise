"""Small client for the Mise server's Home Assistant API."""

from __future__ import annotations

from typing import Any

import aiohttp


class MiseError(Exception):
    """Mise could not be reached or refused the request."""


class MiseAuthError(MiseError):
    """The token is wrong, revoked, or Home Assistant access is turned off in Mise."""


class MiseApi:
    """Talks to /api/ha/* with a bearer token that has the "ha" scope."""

    def __init__(self, session: aiohttp.ClientSession, url: str, token: str) -> None:
        self._session = session
        self._url = url.rstrip("/")
        self._headers = {"Authorization": f"Bearer {token}"}

    async def _request(self, method: str, path: str, json: dict[str, Any] | None = None) -> Any:
        try:
            async with self._session.request(
                method,
                f"{self._url}{path}",
                json=json,
                headers=self._headers,
                timeout=aiohttp.ClientTimeout(total=15),
            ) as resp:
                if resp.status in (401, 403):
                    raise MiseAuthError(await _message(resp))
                if resp.status >= 400:
                    raise MiseError(await _message(resp))
                return await resp.json()
        except aiohttp.ClientError as err:
            raise MiseError(f"Cannot reach Mise: {err}") from err
        except TimeoutError as err:
            raise MiseError("Mise did not answer in time") from err

    async def state(self) -> dict[str, Any]:
        return await self._request("GET", "/api/ha/state")

    async def events(self, since: int) -> dict[str, Any]:
        return await self._request("GET", f"/api/ha/events?since={since}")

    async def shopping(self) -> list[dict[str, Any]]:
        return await self._request("GET", "/api/ha/shopping")

    async def add_shopping(self, text: str, quantity: float | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {"text": text}
        if quantity:
            body["quantity"] = quantity
        return await self._request("POST", "/api/ha/shopping", body)

    async def update_shopping(self, item_id: str, *, status: str | None = None, text: str | None = None) -> None:
        body: dict[str, Any] = {}
        if status:
            body["status"] = status
        if text:
            body["text"] = text
        await self._request("POST", f"/api/ha/shopping/{item_id}", body)

    async def delete_shopping(self, item_id: str) -> None:
        await self._request("DELETE", f"/api/ha/shopping/{item_id}")

    async def add_stock(self, text: str, quantity: float = 1) -> dict[str, Any]:
        return await self._request("POST", "/api/ha/stock", {"text": text, "quantity": quantity})

    async def ask(self, question: str) -> dict[str, Any]:
        return await self._request("POST", "/api/ha/ask", {"question": question})

    async def presence(self, event: str, person: str | None = None, shop: str | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {"event": event}
        if person:
            body["person"] = person
        if shop:
            body["shop"] = shop
        return await self._request("POST", "/api/ha/presence", body)


async def _message(resp: aiohttp.ClientResponse) -> str:
    try:
        data = await resp.json()
        return str(data.get("error") or resp.reason)
    except (aiohttp.ContentTypeError, ValueError):
        return f"HTTP {resp.status}"
