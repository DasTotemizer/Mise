# Home Assistant

## Install the integration

With HACS: **HACS → ⋮ → Custom repositories**, add `https://github.com/DasTotemizer/Mise` as an **Integration**, install **Mise**, and restart Home Assistant.

By hand: copy `custom_components/mise` from this repository into your Home Assistant `config/custom_components/` folder and restart.

## Connect

1. In Mise, **Settings → Integrations → Home Assistant**: turn it on and create a token. Copy it now; it is only shown once.
2. In Home Assistant, **Settings → Devices & services → Add integration → Mise**. Enter Mise's address (the LAN address such as `http://192.168.1.20:8080` is simplest, or your https address) and the token.

If the token is revoked or the integration is turned off in Mise, Home Assistant asks you to sign in again.

## What you get

| Entity | What it shows |
| --- | --- |
| `sensor.mise_kitchen_items_in_stock` | Items in stock, with counts per storage place |
| `sensor.mise_kitchen_running_low` | Staples below their minimum, with names |
| `sensor.mise_kitchen_use_soon` | Things within 3 days of their date |
| `sensor.mise_kitchen_shopping_list_items` | Items on the list |
| `sensor.mise_kitchen_next_meal` | The next planned meal |
| `sensor.mise_kitchen_budget_left`, `sensor.mise_kitchen_spent_this_month` | This month's food budget |
| `binary_sensor.mise_kitchen_holiday_mode`, `..._cooking`, `..._over_budget` | On or off |
| `todo.mise_kitchen_shopping_list` | The shopping list. Ticking an item marks it as in the trolley, not as in stock. |

State refreshes every minute, and straight away when something changes in Mise.

## Events

Mise fires these on the event bus, checked every 20 seconds: `mise_shopping_list_changed`, `mise_inventory_changed`, `mise_meal_plan_changed` and `mise_cooking_mode` (with `active` and `recipe`).

## Services

- `mise.add_to_shopping_list` with `item` and optional `quantity`
- `mise.add_stock` with `item` and `quantity`. The product must already exist in Mise. Returns `speech`.
- `mise.ask` with `question`, returns `speech`. It understands "what's for dinner", "what needs using up", "what's on the shopping list" and "do we have …".
- `mise.presence` with `event` (`near_shop` or `arriving_home`), optional `person` (Mise display name) and `shop`. Sends a push notification with the list when someone is near a shop. Holiday Mode silences it.

## Examples

Shopping reminder near a supermarket (make a zone for it first):

```yaml
automation:
  - alias: Mise list near Tesco
    triggers:
      - trigger: zone
        entity_id: person.sam
        zone: zone.tesco
        event: enter
    actions:
      - action: mise.presence
        data: { event: near_shop, person: Sam, shop: Tesco }
```

Voice: "what's for dinner" with Assist:

```yaml
intent_script:
  MiseDinner:
    action:
      - action: mise.ask
        data: { question: "what's for dinner" }
        response_variable: mise
    speech:
      text: "{{ mise.speech }}"
conversation:
  intents:
    MiseDinner:
      - "what's for dinner"
      - "what are we having (tonight|for tea)"
```

Kitchen light pulses while cooking mode is on:

```yaml
automation:
  - alias: Cooking light
    triggers:
      - trigger: state
        entity_id: binary_sensor.mise_kitchen_cooking
        to: "on"
    actions:
      - action: light.turn_on
        target: { entity_id: light.kitchen }
        data: { brightness_pct: 100 }
```
