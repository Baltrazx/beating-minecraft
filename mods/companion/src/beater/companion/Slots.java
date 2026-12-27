package beater.companion;

import com.google.gson.*;
import java.util.*;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.inventory.*;
import net.minecraft.world.item.*;

/**
 * What the slots of an open window take: asks each one of the device about every item, the question
 * the game itself asks before a click. An answer should change nothing. That is looked at, and a
 * window where it did is not asked again.
 */
final class Slots {
  private static final int MOST = 60; // slots; more is a storage
  private static final Set<Class<?>> TOUCHY = new HashSet<>();
  private static List<ItemStack> all;

  /** One entry for each slot, null for the player's own; null altogether if it cannot be said. */
  static JsonArray of(AbstractContainerMenu menu, ServerPlayer player) {
    if (TOUCHY.contains(menu.getClass()) || menu.slots.stream().filter(s -> !(s.container instanceof Inventory)).count() > MOST) return null;
    if (all == null) all = BuiltInRegistries.ITEM.stream().filter(i -> i != Items.AIR).map(ItemStack::new).toList();
    String before = state(menu, player);
    JsonArray out = new JsonArray();
    try {
      for (Slot slot : menu.slots) out.add(slot.container instanceof Inventory ? JsonNull.INSTANCE : one(slot));
    } catch (RuntimeException e) { out = null; } // wants something only a click has
    if (before.equals(state(menu, player)) && all.stream().allMatch(s -> s.getCount() == 1)) return out;
    all = null;
    TOUCHY.add(menu.getClass());
    System.out.println("beater: asking the slots of " + menu.getClass().getName() + " changed something, not done again");
    return null;
  }

  private static JsonObject one(Slot slot) {
    JsonObject o = new JsonObject();
    JsonArray yes = new JsonArray(), no = new JsonArray();
    for (ItemStack s : all) (slot.mayPlace(s) ? yes : no).add(BuiltInRegistries.ITEM.getId(s.getItem()));
    // the shorter list
    if (yes.size() <= no.size()) o.add("only", yes); else o.add("not", no);
    o.addProperty("limit", slot.getMaxStackSize());
    if (slot.isFake()) o.addProperty("fake", true);
    return o;
  }

  private static String state(AbstractContainerMenu menu, ServerPlayer player) {
    StringBuilder all = new StringBuilder(Windows.describe(menu, player).toString()).append(menu.getCarried());
    for (int i = 0; i < player.getInventory().getContainerSize(); i++) all.append(player.getInventory().getItem(i));
    return all.toString();
  }
}
