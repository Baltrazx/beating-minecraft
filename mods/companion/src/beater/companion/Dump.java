package beater.companion;

import com.google.gson.*;
import java.nio.file.*;
import java.util.*;
import net.minecraft.core.*;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.Identifier;
import net.minecraft.server.MinecraftServer;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.*;
import net.minecraft.world.item.crafting.*;
import net.minecraft.world.level.EmptyBlockGetter;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.shapes.VoxelShape;

/** Writes down everything mods added to the game's registries, with the ids this server uses. */
final class Dump {
  static final String FILE = "mod-data.json";

  static boolean modded(Identifier id) { return !id.getNamespace().equals("minecraft"); }

  /** channels: what mods send to their clients while one connects, see FabricEntry */
  static void write(MinecraftServer server, List<String> channels) throws Exception {
    long start = System.nanoTime();
    JsonObject root = new JsonObject();
    root.addProperty("format", 2); // 2: "making"
    root.addProperty("version", server.getServerVersion());
    JsonArray names = new JsonArray();
    channels.forEach(names::add);
    root.add("channels", names);
    root.addProperty("states", Block.BLOCK_STATE_REGISTRY.size());
    root.add("blocks", blocks());
    root.add("items", items());
    root.add("entities", entities());
    Set<RecipeHolder<?>> crafting = new HashSet<>();
    root.add("recipes", recipes(server, crafting));
    JsonObject making;
    long before = System.nanoTime();
    try { making = Recipes.of(server, crafting); } catch (Throwable e) { // the rest is worth having without it
      making = new JsonObject();
      making.addProperty("failed", e.toString());
    }
    root.add("making", making);
    long spent = System.nanoTime() - before;
    root.add("language", language());
    JsonObject ids = new JsonObject(); // every other registry: just the names and numbers
    for (Registry<?> registry : BuiltInRegistries.REGISTRY) ids(ids, registry);
    root.add("ids", ids);
    Path tmp = Path.of(FILE + ".part");
    Files.writeString(tmp, new Gson().toJson(root));
    System.out.printf("beater: %s took %d ms, %d of that for the recipes of devices%n", FILE, (System.nanoTime() - start) / 1000000, spent / 1000000);
    Files.move(tmp, Path.of(FILE), StandardCopyOption.REPLACE_EXISTING);
  }

  /** The texts of the mods: titles of windows, messages in the chat. */
  private static JsonObject language() {
    Set<String> spaces = new HashSet<>();
    for (Registry<?> registry : BuiltInRegistries.REGISTRY) for (Identifier id : registry.keySet()) if (modded(id)) spaces.add(id.getNamespace());
    JsonObject o = new JsonObject();
    for (String space : spaces) {
      try (var file = Dump.class.getResourceAsStream("/assets/" + space + "/lang/en_us.json")) {
        if (file == null) continue;
        for (var e : JsonParser.parseReader(new java.io.InputStreamReader(file, java.nio.charset.StandardCharsets.UTF_8)).getAsJsonObject().entrySet()) o.add(e.getKey(), e.getValue());
      } catch (Exception ignored) { } // a broken file costs the mod its texts only
    }
    return o;
  }

  private static <T> void ids(JsonObject out, Registry<T> registry) {
    JsonObject o = new JsonObject();
    for (T value : registry) {
      Identifier id = registry.getKey(value);
      if (id != null && modded(id)) o.addProperty(id.toString(), registry.getId(value));
    }
    if (o.size() > 0) out.add(registry.key().identifier().toString(), o);
  }

  private static JsonArray boxes(VoxelShape shape) {
    JsonArray a = new JsonArray();
    for (AABB b : shape.toAabbs()) {
      JsonArray box = new JsonArray();
      for (double v : new double[] { b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ }) box.add(Math.round(v * 1e5) / 1e5);
      a.add(box);
    }
    return a;
  }

  private static JsonArray blocks() {
    JsonArray out = new JsonArray();
    List<Item> tools = new ArrayList<>();
    for (Item item : BuiltInRegistries.ITEM) if (item.components().has(net.minecraft.core.component.DataComponents.TOOL)) tools.add(item);
    for (Block block : BuiltInRegistries.BLOCK) {
      Identifier id = BuiltInRegistries.BLOCK.getKey(block);
      if (!modded(id)) continue;
      BlockState first = block.defaultBlockState();
      JsonObject o = new JsonObject();
      o.addProperty("id", BuiltInRegistries.BLOCK.getId(block));
      o.addProperty("name", id.toString());
      o.addProperty("label", Component.translatable(block.getDescriptionId()).getString());
      o.addProperty("key", block.getDescriptionId());
      List<BlockState> states = block.getStateDefinition().getPossibleStates();
      o.addProperty("min", Block.getId(states.getFirst()));
      o.addProperty("max", Block.getId(states.getLast()));
      o.addProperty("default", Block.getId(first));
      o.addProperty("resistance", block.getExplosionResistance());
      o.addProperty("light", first.getLightEmission());
      o.addProperty("dampening", first.getLightDampening());
      o.addProperty("occludes", first.canOcclude());
      o.addProperty("entity", first.hasBlockEntity());
      o.addProperty("climbable", first.is(BlockTags.CLIMBABLE, s -> true));
      o.addProperty("fluid", !first.getFluidState().isEmpty() && first.getBlock() instanceof net.minecraft.world.level.block.LiquidBlock);
      o.addProperty("replaceable", first.canBeReplaced());
      o.addProperty("item", BuiltInRegistries.ITEM.getId(block.asItem()));
      try { o.addProperty("hardness", first.getDestroySpeed(EmptyBlockGetter.INSTANCE, BlockPos.ZERO)); } catch (Throwable e) { o.addProperty("hardness", block.defaultDestroyTime()); }
      for (var tag : List.of(BlockTags.MINEABLE_WITH_PICKAXE, BlockTags.MINEABLE_WITH_AXE, BlockTags.MINEABLE_WITH_SHOVEL, BlockTags.MINEABLE_WITH_HOE)) {
        if (first.is(tag, s -> true)) o.addProperty("material", tag.location().getPath());
      }
      if (first.requiresCorrectToolForDrops()) {
        JsonArray harvest = new JsonArray();
        for (Item tool : tools) if (new ItemStack(tool).isCorrectToolForDrops(first)) harvest.add(BuiltInRegistries.ITEM.getId(tool));
        o.add("harvest", harvest);
      }
      JsonArray properties = new JsonArray();
      for (Property<?> p : block.getStateDefinition().getProperties()) properties.add(property(p));
      o.add("properties", properties);
      // the shape of every state, equal ones once
      JsonArray shapes = new JsonArray();
      JsonArray byState = new JsonArray();
      Map<String, Integer> known = new HashMap<>();
      for (BlockState state : states) {
        JsonArray shape;
        try { shape = boxes(state.getCollisionShape(EmptyBlockGetter.INSTANCE, BlockPos.ZERO)); } catch (Throwable e) { shape = JsonParser.parseString("[[0,0,0,1,1,1]]").getAsJsonArray(); }
        JsonArray found = shape;
        byState.add(known.computeIfAbsent(shape.toString(), k -> { shapes.add(found); return shapes.size() - 1; }));
      }
      o.add("shapes", shapes);
      o.add("shapeOf", byState);
      out.add(o);
    }
    return out;
  }

  private static <T extends Comparable<T>> JsonObject property(Property<T> p) {
    JsonObject o = new JsonObject();
    o.addProperty("name", p.getName());
    o.addProperty("type", p.getValueClass() == Boolean.class ? "bool" : p.getValueClass() == Integer.class ? "int" : "enum");
    JsonArray values = new JsonArray();
    for (T v : p.getPossibleValues()) values.add(p.getName(v));
    o.add("values", values);
    return o;
  }

  private static JsonArray items() {
    JsonArray out = new JsonArray();
    for (Item item : BuiltInRegistries.ITEM) {
      Identifier id = BuiltInRegistries.ITEM.getKey(item);
      if (!modded(id)) continue;
      JsonObject o = new JsonObject();
      o.addProperty("id", BuiltInRegistries.ITEM.getId(item));
      o.addProperty("name", id.toString());
      o.addProperty("label", new ItemStack(item).getHoverName().getString());
      o.addProperty("key", item.getDescriptionId());
      o.addProperty("stack", item.getDefaultMaxStackSize());
      int wear = new ItemStack(item).getMaxDamage();
      if (wear > 0) o.addProperty("durability", wear);
      out.add(o);
    }
    return out;
  }

  private static JsonArray entities() {
    JsonArray out = new JsonArray();
    for (EntityType<?> type : BuiltInRegistries.ENTITY_TYPE) {
      Identifier id = BuiltInRegistries.ENTITY_TYPE.getKey(type);
      if (!modded(id)) continue;
      JsonObject o = new JsonObject();
      o.addProperty("id", BuiltInRegistries.ENTITY_TYPE.getId(type));
      o.addProperty("name", id.toString());
      o.addProperty("width", type.getWidth());
      o.addProperty("height", type.getHeight());
      o.addProperty("category", type.getCategory().getName());
      out.add(o);
    }
    return out;
  }

  private static JsonArray choices(Ingredient ingredient) {
    JsonArray a = new JsonArray();
    ingredient.items().forEach(i -> a.add(BuiltInRegistries.ITEM.getId(i.value())));
    return a;
  }

  /** Crafting recipes that make or need something a mod added. */
  private static JsonArray recipes(MinecraftServer server, Set<RecipeHolder<?>> written) {
    JsonArray out = new JsonArray();
    for (RecipeHolder<?> holder : server.getRecipeManager().getRecipes()) {
      if (!modded(holder.id().identifier())) continue;
      try {
        JsonObject o = new JsonObject();
        ItemStack result;
        JsonArray cells = new JsonArray();
        if (holder.value() instanceof ShapedRecipe r) {
          result = r.assemble(CraftingInput.EMPTY);
          o.addProperty("width", r.getWidth());
          for (Optional<Ingredient> i : r.getIngredients()) cells.add(i.map(Dump::choices).orElseGet(JsonArray::new));
        } else if (holder.value() instanceof ShapelessRecipe r) {
          result = r.assemble(CraftingInput.EMPTY);
          for (Ingredient i : r.placementInfo().ingredients()) cells.add(choices(i));
        } else continue;
        if (result.isEmpty()) continue;
        o.addProperty("result", BuiltInRegistries.ITEM.getId(result.getItem()));
        o.addProperty("count", result.getCount());
        o.add("cells", cells);
        out.add(o);
        written.add(holder);
      } catch (Throwable ignored) { } // a recipe that is computed from what lies in the grid
    }
    return out;
  }
}
