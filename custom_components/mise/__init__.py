"""The Mise kitchen integration."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.event import async_track_time_interval

from .api import MiseApi, MiseError
from .const import CONF_TOKEN, CONF_URL, DOMAIN, EVENTS_INTERVAL_SECONDS
from .coordinator import MiseCoordinator

PLATFORMS = [Platform.SENSOR, Platform.BINARY_SENSOR, Platform.TODO]

type MiseConfigEntry = ConfigEntry[MiseCoordinator]

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: dict[str, Any]) -> bool:
    """Register the Mise services once."""

    def _coordinator() -> MiseCoordinator:
        entries = hass.config_entries.async_loaded_entries(DOMAIN)
        if not entries:
            raise HomeAssistantError("Mise is not set up")
        return entries[0].runtime_data

    async def add_to_list(call: ServiceCall) -> None:
        coord = _coordinator()
        try:
            await coord.api.add_shopping(call.data["item"], call.data.get("quantity"))
        except MiseError as err:
            raise HomeAssistantError(str(err)) from err
        await coord.async_request_refresh()

    async def add_stock(call: ServiceCall) -> ServiceResponse:
        coord = _coordinator()
        try:
            res = await coord.api.add_stock(call.data["item"], call.data.get("quantity", 1))
        except MiseError as err:
            raise HomeAssistantError(str(err)) from err
        await coord.async_request_refresh()
        return {"speech": res.get("speech", "")}

    async def ask(call: ServiceCall) -> ServiceResponse:
        try:
            res = await _coordinator().api.ask(call.data["question"])
        except MiseError as err:
            raise HomeAssistantError(str(err)) from err
        return {"speech": res.get("speech", "")}

    async def near_shop(call: ServiceCall) -> ServiceResponse:
        try:
            res = await _coordinator().api.presence(call.data.get("event", "near_shop"), call.data.get("person"), call.data.get("shop"))
        except MiseError as err:
            raise HomeAssistantError(str(err)) from err
        return {"notified": res.get("notified", 0)}

    hass.services.async_register(
        DOMAIN,
        "add_to_shopping_list",
        add_to_list,
        schema=vol.Schema({vol.Required("item"): cv.string, vol.Optional("quantity"): vol.Coerce(float)}),
    )
    hass.services.async_register(
        DOMAIN,
        "add_stock",
        add_stock,
        schema=vol.Schema({vol.Required("item"): cv.string, vol.Optional("quantity", default=1): vol.Coerce(float)}),
        supports_response=SupportsResponse.OPTIONAL,
    )
    hass.services.async_register(
        DOMAIN, "ask", ask, schema=vol.Schema({vol.Required("question"): cv.string}), supports_response=SupportsResponse.ONLY
    )
    hass.services.async_register(
        DOMAIN,
        "presence",
        near_shop,
        schema=vol.Schema(
            {
                vol.Optional("event", default="near_shop"): vol.In(["near_shop", "arriving_home"]),
                vol.Optional("person"): cv.string,
                vol.Optional("shop"): cv.string,
            }
        ),
        supports_response=SupportsResponse.OPTIONAL,
    )
    return True


async def async_setup_entry(hass: HomeAssistant, entry: MiseConfigEntry) -> bool:
    """Connect to Mise."""
    api = MiseApi(async_get_clientsession(hass), entry.data[CONF_URL], entry.data[CONF_TOKEN])
    coordinator = MiseCoordinator(hass, entry, api)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator
    await coordinator.async_poll_events()  # sets the cursor without replaying history

    async def _poll(_now: Any) -> None:
        await coordinator.async_poll_events()

    entry.async_on_unload(async_track_time_interval(hass, _poll, timedelta(seconds=EVENTS_INTERVAL_SECONDS)))
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: MiseConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
