"""Binary sensors: Holiday Mode, cooking, over budget."""

from __future__ import annotations

from typing import Any

from homeassistant.components.binary_sensor import BinarySensorEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .entity import MiseEntity


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities: AddEntitiesCallback) -> None:
    c = entry.runtime_data
    async_add_entities([HolidaySensor(c, "holiday"), CookingSensor(c, "cooking"), OverBudgetSensor(c, "over_budget")])


class HolidaySensor(MiseEntity, BinarySensorEntity):
    _attr_icon = "mdi:airplane"

    @property
    def is_on(self) -> bool:
        return bool(self.state_data.get("holiday"))


class CookingSensor(MiseEntity, BinarySensorEntity):
    _attr_icon = "mdi:pot-steam"

    @property
    def is_on(self) -> bool:
        return bool(self.state_data["cooking"]["active"])

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"recipe": self.state_data["cooking"].get("recipe")}


class OverBudgetSensor(MiseEntity, BinarySensorEntity):
    _attr_icon = "mdi:cash-remove"

    @property
    def is_on(self) -> bool:
        return bool(self.state_data["budget"].get("over"))
