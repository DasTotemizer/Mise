"""The Mise shopping list as a Home Assistant to-do list."""

from __future__ import annotations

from homeassistant.components.todo import TodoItem, TodoItemStatus, TodoListEntity, TodoListEntityFeature
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .api import MiseError
from .entity import MiseEntity


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities: AddEntitiesCallback) -> None:
    async_add_entities([MiseShoppingList(entry.runtime_data, "shopping_list")])


class MiseShoppingList(MiseEntity, TodoListEntity):
    _attr_icon = "mdi:cart"
    _attr_supported_features = (
        TodoListEntityFeature.CREATE_TODO_ITEM | TodoListEntityFeature.UPDATE_TODO_ITEM | TodoListEntityFeature.DELETE_TODO_ITEM
    )

    @property
    def todo_items(self) -> list[TodoItem]:
        return [
            TodoItem(
                uid=i["id"],
                summary=i["summary"],
                status=TodoItemStatus.COMPLETED if i["status"] == "completed" else TodoItemStatus.NEEDS_ACTION,
            )
            for i in self.coordinator.data["shopping"]
        ]

    async def async_create_todo_item(self, item: TodoItem) -> None:
        await self._call(self.coordinator.api.add_shopping(item.summary or ""))

    async def async_update_todo_item(self, item: TodoItem) -> None:
        old = next((i for i in self.coordinator.data["shopping"] if i["id"] == item.uid), None)
        status = "completed" if item.status == TodoItemStatus.COMPLETED else "needs_action"
        text = item.summary if old is None or item.summary != old["summary"] else None
        await self._call(self.coordinator.api.update_shopping(item.uid or "", status=status, text=text))

    async def async_delete_todo_items(self, uids: list[str]) -> None:
        for uid in uids:
            await self._call(self.coordinator.api.delete_shopping(uid))

    async def _call(self, coro) -> None:
        try:
            await coro
        except MiseError as err:
            raise HomeAssistantError(str(err)) from err
        await self.coordinator.async_request_refresh()
