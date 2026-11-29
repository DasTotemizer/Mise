"""Sensors: stock, low stock, expiring, shopping, next meal, budget."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from homeassistant.components.sensor import SensorEntity, SensorEntityDescription, SensorStateClass
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .entity import MiseEntity


@dataclass(frozen=True, kw_only=True)
class MiseSensorDescription(SensorEntityDescription):
    value: Callable[[dict[str, Any]], Any]
    attrs: Callable[[dict[str, Any]], dict[str, Any]] = lambda s: {}


def _meal(s: dict[str, Any]) -> str | None:
    m = s.get("next_meal")
    return m.get("title") if m else None


SENSORS: tuple[MiseSensorDescription, ...] = (
    MiseSensorDescription(
        key="stock_items",
        icon="mdi:fridge-outline",
        state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement="items",
        value=lambda s: s["stock_items"],
        attrs=lambda s: {"by_location": s.get("stock_by_location", {})},
    ),
    MiseSensorDescription(
        key="low_stock",
        icon="mdi:package-down",
        state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement="items",
        value=lambda s: s["low_stock_count"],
        attrs=lambda s: {"items": s.get("low_stock", [])},
    ),
    MiseSensorDescription(
        key="expiring",
        icon="mdi:clock-alert-outline",
        state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement="items",
        value=lambda s: s["expiring_count"],
        attrs=lambda s: {"items": s.get("expiring", [])},
    ),
    MiseSensorDescription(
        key="shopping",
        icon="mdi:cart-outline",
        state_class=SensorStateClass.MEASUREMENT,
        native_unit_of_measurement="items",
        value=lambda s: s["shopping_count"],
        attrs=lambda s: {"items": s.get("shopping", [])},
    ),
    MiseSensorDescription(
        key="next_meal",
        icon="mdi:silverware-fork-knife",
        value=_meal,
        attrs=lambda s: dict(s.get("next_meal") or {}),
    ),
    MiseSensorDescription(
        key="budget_remaining",
        icon="mdi:cash",
        native_unit_of_measurement="GBP",
        device_class=None,
        value=lambda s: s["budget"]["remaining"] if s["budget"]["budget"] is not None else None,
        attrs=lambda s: dict(s["budget"]),
    ),
    MiseSensorDescription(
        key="spent_this_month",
        icon="mdi:receipt-text-outline",
        native_unit_of_measurement="GBP",
        state_class=SensorStateClass.TOTAL,
        value=lambda s: s["budget"]["spent"],
    ),
)


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities: AddEntitiesCallback) -> None:
    coordinator = entry.runtime_data
    async_add_entities(MiseSensor(coordinator, d) for d in SENSORS)


class MiseSensor(MiseEntity, SensorEntity):
    entity_description: MiseSensorDescription

    def __init__(self, coordinator, description: MiseSensorDescription) -> None:
        super().__init__(coordinator, description.key)
        self.entity_description = description

    @property
    def native_value(self) -> Any:
        return self.entity_description.value(self.state_data)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return self.entity_description.attrs(self.state_data)
