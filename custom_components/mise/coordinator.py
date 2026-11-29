"""Polls Mise for state and the shopping list, and relays Mise events."""

from __future__ import annotations

from datetime import timedelta
import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import MiseApi, MiseAuthError, MiseError
from .const import DOMAIN, EVENT_PREFIX, STATE_INTERVAL_SECONDS

_LOGGER = logging.getLogger(__name__)


class MiseCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """Holds {"state": ..., "shopping": [...]} from Mise."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, api: MiseApi) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=timedelta(seconds=STATE_INTERVAL_SECONDS),
        )
        self.api = api
        self.events_cursor: int = 0

    async def _async_update_data(self) -> dict[str, Any]:
        try:
            state = await self.api.state()
            shopping = await self.api.shopping()
        except MiseAuthError as err:
            raise ConfigEntryAuthFailed(str(err)) from err
        except MiseError as err:
            raise UpdateFailed(str(err)) from err
        return {"state": state, "shopping": shopping}

    async def async_poll_events(self) -> None:
        """Fire Mise events on the HA bus and refresh when something changed."""
        try:
            res = await self.api.events(self.events_cursor)
        except MiseError as err:
            _LOGGER.debug("Mise events poll failed: %s", err)
            return
        first = self.events_cursor == 0
        self.events_cursor = int(res.get("cursor") or self.events_cursor)
        events = res.get("events") or []
        if first:
            return
        for ev in events:
            self.hass.bus.async_fire(f"{EVENT_PREFIX}{ev['type']}", {**(ev.get("data") or {}), "at": ev.get("at")})
        if events:
            await self.async_request_refresh()
