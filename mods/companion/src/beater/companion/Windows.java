package beater.companion;

import com.google.gson.*;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.inventory.*;

/** Says what is in the window a player has open: slots with their place, and the mod's own data. */
final class Windows {
  interface Sender { void send(ServerPlayer player, byte[] json); }

  /** One example of each window that was ever open, for mods/refine. Without anything of the player. */
  static final Path EXAMPLES = Path.of("mod-windows.json");

  private final Map<UUID, String> last = new HashMap<>();
  private final Map<UUID, JsonArray> stored = new HashMap<>();
  private final Set<String> storing = new HashSet<>(); // windows seen with something stored

  /** Once per tick and player; sends when something changed. */
  void look(ServerPlayer player, int tick, Sender sender) {
    AbstractContainerMenu menu = player.containerMenu;
    if (menu == player.inventoryMenu) {
      stored.remove(player.getUUID());
      if (last.remove(player.getUUID()) != null) sender.send(player, "{}".getBytes(StandardCharsets.UTF_8));
      return;
    }
    if (last.containsKey(player.getUUID()) && tick % 5 != 0) return;
    JsonObject window = describe(menu, player);
    // looking for them is more work: once a second
    if (window.has("data")) {
      if (tick % 20 < 5 || !stored.containsKey(player.getUUID())) {
        JsonArray found = new JsonArray();
        try { found = Stored.of(menu); } catch (RuntimeException e) { } // changed while it was read
        stored.put(player.getUUID(), found);
      }
      if (stored.get(player.getUUID()).size() > 0) window.add("stored", stored.get(player.getUUID()));
      // the stored things can come a moment after the window
      if (!last.containsKey(player.getUUID()) || window.has("stored") && storing.add(window.get("type").getAsString())) example(menu, window);
    }
    String json = window.toString();
    String before = last.put(player.getUUID(), json);
    if (json.equals(before)) return;
    // once for each window: it is long and does not change
    if (!same(before, menu.containerId)) {
      JsonArray takes = Slots.of(menu, player);
      if (takes != null) { window.add("takes", takes); json = window.toString(); }
    }
    sender.send(player, json.getBytes(StandardCharsets.UTF_8));
  }

  private static boolean same(String before, int id) { return before != null && before.startsWith("{\"id\":" + id + ","); }

  void forget(UUID player) { last.remove(player); stored.remove(player); }

  static JsonObject describe(AbstractContainerMenu menu, ServerPlayer player) {
    JsonObject o = new JsonObject();
    o.addProperty("id", menu.containerId);
    String type = null;
    try { type = String.valueOf(BuiltInRegistries.MENU.getKey(menu.getType())); } catch (UnsupportedOperationException e) { } // made without a type
    o.addProperty("type", type);
    JsonArray slots = new JsonArray();
    for (Slot slot : menu.slots) {
      JsonObject s = Json.stack(slot.getItem(), player);
      s.addProperty("x", slot.x);
      s.addProperty("y", slot.y);
      if (slot.container instanceof Inventory) s.addProperty("own", true);
      if (!slot.isActive()) s.addProperty("hidden", true);
      // only to be asked while something is in it: many say no for an empty one
      if (slot.hasItem() && !slot.mayPickup(player)) s.addProperty("locked", true);
      slots.add(s);
    }
    o.add("slots", slots);
    // the numbers the game itself keeps in step with the client: progress, energy and the like
    JsonArray values = new JsonArray();
    for (DataSlot value : values(menu)) values.add(value.get());
    if (values.size() > 0) o.add("values", values);
    if (type != null && !type.startsWith("minecraft:")) o.add("data", Json.fields(menu, AbstractContainerMenu.class));
    return o;
  }

  @SuppressWarnings("unchecked")
  private static List<DataSlot> values(AbstractContainerMenu menu) {
    try {
      var field = AbstractContainerMenu.class.getDeclaredField("dataSlots");
      field.setAccessible(true);
      return (List<DataSlot>) field.get(menu);
    } catch (ReflectiveOperationException e) { return List.of(); }
  }

  private static void example(AbstractContainerMenu menu, JsonObject window) {
    try {
      JsonObject all = Files.exists(EXAMPLES) ? JsonParser.parseString(Files.readString(EXAMPLES)).getAsJsonObject() : new JsonObject();
      JsonObject one = window.deepCopy();
      for (JsonElement e : one.getAsJsonArray("slots")) for (String key : List.of("item", "count", "label", "tooltip", "locked")) e.getAsJsonObject().remove(key);
      // that it stores things, once it was seen with some; not which
      String type = window.get("type").getAsString();
      boolean stores = one.remove("stored") != null || all.has(type) && all.getAsJsonObject(type).has("stored");
      if (stores) one.addProperty("stored", true);
      one.remove("id");
      one.addProperty("class", menu.getClass().getName());
      all.add(type, one);
      Files.writeString(EXAMPLES, all.toString());
    } catch (IOException | RuntimeException e) { } // only an example
  }
}
