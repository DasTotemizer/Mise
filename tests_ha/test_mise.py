"""Tests for the Mise Home Assistant integration, with the Mise server mocked."""

from datetime import timedelta

from homeassistant import config_entries
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed, async_capture_events

from custom_components.mise.const import DOMAIN

URL = "http://mise.local:3000"

STATE = {
    "stock_items": 12,
    "stock_by_location": {"Fridge": 5},
    "low_stock_count": 1,
    "low_stock": ["Milk"],
    "expiring_count": 2,
    "expiring": [{"name": "Chicken", "date": "2026-11-30", "estimated": False}],
    "shopping_count": 1,
    "shopping": ["Bread"],
    "next_meal": {"date": "2026-11-29", "slot": "dinner", "title": "Chilli"},
    "budget": {"month": "2026-11", "budget": 300, "spent": 120.5, "remaining": 179.5, "forecast": 250, "over": False},
    "cooking": {"active": True, "recipe": "Chilli"},
    "holiday": False,
}
SHOPPING = [{"id": "a1", "summary": "Bread", "status": "needs_action", "version": 1}]


def mock_server(aioclient_mock, events=None):
    aioclient_mock.get(f"{URL}/api/ha/state", json=STATE)
    aioclient_mock.get(f"{URL}/api/ha/shopping", json=SHOPPING)
    aioclient_mock.get(f"{URL}/api/ha/events?since=0", json={"cursor": 5, "events": []})
    aioclient_mock.get(f"{URL}/api/ha/events?since=5", json={"cursor": 6, "events": events or []})


async def setup(hass, aioclient_mock, events=None):
    mock_server(aioclient_mock, events)
    entry = MockConfigEntry(domain=DOMAIN, data={"url": URL, "token": "mise_x"}, unique_id=URL)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def test_config_flow(hass: HomeAssistant, aioclient_mock) -> None:
    aioclient_mock.get(f"{URL}/api/ha/state", status=401, json={"error": "bad token"})
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": config_entries.SOURCE_USER})
    assert result["type"] is FlowResultType.FORM
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {"url": URL + "/", "token": "nope"})
    assert result["errors"] == {"base": "invalid_auth"}

    aioclient_mock.clear_requests()
    mock_server(aioclient_mock)
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {"url": URL + "/", "token": "mise_x"})
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {"url": URL, "token": "mise_x"}


async def test_cannot_connect(hass: HomeAssistant, aioclient_mock) -> None:
    aioclient_mock.get(f"{URL}/api/ha/state", exc=TimeoutError())
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": config_entries.SOURCE_USER})
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {"url": URL, "token": "x"})
    assert result["errors"] == {"base": "cannot_connect"}


async def test_entities(hass: HomeAssistant, aioclient_mock) -> None:
    await setup(hass, aioclient_mock)
    assert hass.states.get("sensor.mise_kitchen_items_in_stock").state == "12"
    assert hass.states.get("sensor.mise_kitchen_running_low").attributes["items"] == ["Milk"]
    assert hass.states.get("sensor.mise_kitchen_next_meal").state == "Chilli"
    assert hass.states.get("sensor.mise_kitchen_budget_left").state == "179.5"
    assert hass.states.get("binary_sensor.mise_kitchen_cooking").state == "on"
    assert hass.states.get("binary_sensor.mise_kitchen_holiday_mode").state == "off"
    assert hass.states.get("todo.mise_kitchen_shopping_list").state == "1"


async def test_todo_and_services(hass: HomeAssistant, aioclient_mock) -> None:
    await setup(hass, aioclient_mock)
    aioclient_mock.post(f"{URL}/api/ha/shopping", json={"id": "b2"})
    aioclient_mock.post(f"{URL}/api/ha/shopping/a1", json={"ok": True})
    aioclient_mock.delete(f"{URL}/api/ha/shopping/a1", json={"ok": True})
    aioclient_mock.post(f"{URL}/api/ha/ask", json={"speech": "Chilli for dinner."})
    aioclient_mock.post(f"{URL}/api/ha/stock", json={"ok": True, "speech": "Added 6 eggs."})

    ent = "todo.mise_kitchen_shopping_list"
    await hass.services.async_call("todo", "add_item", {"item": "Eggs"}, target={"entity_id": ent}, blocking=True)
    await hass.services.async_call("todo", "update_item", {"item": "Bread", "status": "completed"}, target={"entity_id": ent}, blocking=True)
    await hass.services.async_call("todo", "remove_item", {"item": "Bread"}, target={"entity_id": ent}, blocking=True)

    calls = {(m, str(u)): d for m, u, d, _ in aioclient_mock.mock_calls}
    assert calls[("POST", f"{URL}/api/ha/shopping")] == {"text": "Eggs"}
    assert calls[("POST", f"{URL}/api/ha/shopping/a1")] == {"status": "completed"}
    assert ("DELETE", f"{URL}/api/ha/shopping/a1") in calls

    res = await hass.services.async_call(DOMAIN, "ask", {"question": "What's for dinner?"}, blocking=True, return_response=True)
    assert res == {"speech": "Chilli for dinner."}
    res = await hass.services.async_call(DOMAIN, "add_stock", {"item": "eggs", "quantity": 6}, blocking=True, return_response=True)
    assert res == {"speech": "Added 6 eggs."}


async def test_events_fired(hass: HomeAssistant, aioclient_mock) -> None:
    await setup(hass, aioclient_mock, events=[{"id": 6, "type": "item_expiring", "data": {"name": "Chicken"}, "at": "2026-11-29T10:00:00Z"}])
    captured = async_capture_events(hass, "mise_item_expiring")
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=25))
    await hass.async_block_till_done()
    assert len(captured) == 1
    assert captured[0].data["name"] == "Chicken"


async def test_auth_failure_starts_reauth(hass: HomeAssistant, aioclient_mock) -> None:
    aioclient_mock.get(f"{URL}/api/ha/state", status=403, json={"error": "Home Assistant integration is turned off"})
    entry = MockConfigEntry(domain=DOMAIN, data={"url": URL, "token": "mise_x"}, unique_id=URL)
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    flows = hass.config_entries.flow.async_progress()
    assert any(f["context"]["source"] == "reauth" for f in flows)
