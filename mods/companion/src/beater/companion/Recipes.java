package beater.companion;

import com.google.gson.*;
import com.mojang.serialization.JsonOps;
import java.lang.classfile.ClassFile;
import java.lang.classfile.constantpool.*;
import java.lang.reflect.*;
import java.util.*;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.*;
import net.minecraft.server.MinecraftServer;
import net.minecraft.util.context.ContextMap;
import net.minecraft.world.item.*;
import net.minecraft.world.item.crafting.*;
import net.minecraft.world.item.crafting.display.*;
import net.minecraft.world.level.block.*;
import net.minecraft.world.level.block.entity.BlockEntity;

/**
 * Every recipe that is not plain crafting (`written`, see Dump.recipes), of the game and of all mods, in one form. Knows no mod.
 * What a recipe says is taken from, in this order: what the game itself asks every recipe (what to
 * place, how to show it), the JSON its own serializer writes, the fields of the object. Only names
 * such as "result" or "cooking_time" tell what a value is; what has another name is listed as
 * "other", and what is not known as "missing".
 */
final class Recipes {
  // all without underscores and in lower case; the first that fits counts
  private static final Pattern
    IGNORED = Pattern.compile("type|group|category|shownotification|commoninfo|bookinfo|sound|.*book.*|pattern|key|placementinfo|craftingstation|fuel"),
    CONTAINER = Pattern.compile(".*(container|vessel)(item|stack)?"),
    TOOL = Pattern.compile(".*(tool|catalyst|mold|mould)"),
    FLUID = Pattern.compile(".*(fluid|liquid|tank).*"),
    ENERGY = Pattern.compile(".*(energy|power|mana|heat|temperature|pressure|stress).*"),
    TIME = Pattern.compile(".*(time|duration|ticks)"),
    EXPERIENCE = Pattern.compile("experience|xp|exp"),
    RESULT = Pattern.compile("(result|output|byproduct|secondar|extraoutput|extraresult).*"),
    INGREDIENT = Pattern.compile(".*(ingredient|input|reagent|material).*|base|addition|template|sources?|part"),
    CHANCE = Pattern.compile("chance|probability"),
    COUNT = Pattern.compile("count|amount|quantity");

  private final MinecraftServer server;
  private final RegistryOps<JsonElement> ops;
  private final ContextMap context;
  private final Map<RecipeType<?>, JsonObject> types = new LinkedHashMap<>();
  private final Map<RecipeType<?>, Set<String>> classes = new HashMap<>(); // of its recipes
  private final Map<RecipeType<?>, Set<String>> stations = new HashMap<>();

  private Recipes(MinecraftServer server) {
    this.server = server;
    ops = server.registryAccess().createSerializationContext(JsonOps.INSTANCE);
    context = SlotDisplayContext.fromLevel(server.overworld());
  }

  static JsonObject of(MinecraftServer server, Set<RecipeHolder<?>> written) {
    Recipes all = new Recipes(server);
    JsonArray recipes = new JsonArray();
    for (RecipeHolder<?> holder : server.getRecipeManager().getRecipes()) {
      Recipe<?> r = holder.value();
      if (written.contains(holder)) continue;
      if (!Dump.modded(holder.id().identifier()) && (r instanceof ShapedRecipe || r instanceof ShapelessRecipe)) continue; // the bot has these
      recipes.add(all.recipe(holder.id().identifier(), r));
    }
    all.devices();
    JsonObject out = new JsonObject();
    out.add("recipes", recipes);
    JsonObject types = new JsonObject();
    all.types.forEach((type, o) -> types.add(name(type), o));
    out.add("types", types);
    JsonObject fuels = new JsonObject(); // item -> ticks
    var values = server.overworld().fuelValues();
    for (Item item : values.fuelItems()) fuels.addProperty(String.valueOf(BuiltInRegistries.ITEM.getId(item)), values.burnDuration(new ItemStack(item)));
    out.add("fuels", fuels);
    return out;
  }

  private static String name(RecipeType<?> type) { return String.valueOf(BuiltInRegistries.RECIPE_TYPE.getKey(type)); }

  // ---- one recipe ----

  private static final class Found {
    final List<JsonObject> ingredients = new ArrayList<>(), results = new ArrayList<>();
    JsonArray container, tool;
    Number time, experience;
    final JsonObject fluids = new JsonObject(), energy = new JsonObject(), other = new JsonObject();
    boolean special; // an ingredient that looks at more than the item
  }

  private JsonObject recipe(Identifier id, Recipe<?> r) {
    JsonObject o = new JsonObject();
    o.addProperty("id", id.toString());
    o.addProperty("type", name(r.getType()));
    Found all = new Found();
    String broken = null;
    JsonArray cells = new JsonArray(); // where each ingredient lies in the pattern, row by row
    boolean gaps = false;
    int width = width(r, 2);
    try {
      PlacementInfo place = r.placementInfo();
      if (!place.isImpossibleToPlace()) for (int n = 0; n < place.slotsToIngredientIndex().size(); n++) {
        int i = place.slotsToIngredientIndex().getInt(n);
        if (i < 0) continue;
        all.ingredients.add(ingredient(place.ingredients().get(i), 1));
        cells.add(n);
      }
      gaps = place.slotsToIngredientIndex().size() > cells.size();
    } catch (Throwable e) { broken = e.toString(); }
    boolean placed = !all.ingredients.isEmpty();
    Found shown = new Found();
    try {
      for (RecipeDisplay display : r.display()) {
        for (ItemStack s : display.craftingStation().resolveForStacks(context)) if (!s.isEmpty()) stations.computeIfAbsent(r.getType(), k -> new TreeSet<>()).add(BuiltInRegistries.ITEM.getKey(s.getItem()).toString());
        if (display.getClass().isRecord()) for (RecordComponent c : display.getClass().getRecordComponents()) {
          c.getAccessor().setAccessible(true);
          java(shown, c.getName(), c.getAccessor().invoke(display));
        }
        break; // the others show the same in another way
      }
    } catch (Throwable e) { broken = e.toString(); }
    Found written = new Found();
    try { json(written, r); } catch (Throwable e) { broken = e.toString(); }
    Found fields = new Found();
    for (Class<?> c = r.getClass(); c != null && c != Object.class; c = c.getSuperclass()) for (Field f : c.getDeclaredFields()) {
      if (Modifier.isStatic(f.getModifiers())) continue;
      try { f.setAccessible(true); java(fields, f.getName(), f.get(r)); } catch (Throwable ignored) { } // closed to reflection
    }

    List<Found> sources = List.of(shown, written, fields);
    if (!placed) for (Found f : sources) if (!f.ingredients.isEmpty()) { all.ingredients.addAll(f.ingredients); break; }
    // what is to be placed has no numbers, the JSON may
    if (placed && written.ingredients.stream().anyMatch(i -> i.has("count"))) { all.ingredients.clear(); all.ingredients.addAll(written.ingredients); }
    // the display has only the item, the others may know chances
    for (Found f : List.of(written, shown, fields)) if (!f.results.isEmpty()) { all.results.addAll(f.results); break; }
    if (all.results.isEmpty() && !r.isSpecial()) try { // some ignore what they are given
      ItemStack made = assemble(r);
      if (!made.isEmpty()) all.results.add(stack(made));
    } catch (Throwable ignored) { } // computed from what lies in it
    for (Found f : sources) {
      if (all.container == null) all.container = f.container;
      if (all.tool == null) all.tool = f.tool;
      if (all.time == null) all.time = f.time;
      if (all.experience == null) all.experience = f.experience;
      all.special |= f.special;
    }
    JsonArray missing = new JsonArray();
    if (all.ingredients.isEmpty() || all.ingredients.stream().anyMatch(i -> i.getAsJsonArray("items").isEmpty())) missing.add("ingredients");
    if (all.results.isEmpty()) missing.add("results");
    if (all.special) missing.add("an ingredient looks at more than the item");
    boolean shaped = (width > 0 || gaps) && placed && cells.size() == all.ingredients.size();
    if (shaped && width == 0) missing.add("the width of the pattern");
    for (String key : written.other.keySet()) missing.add("meaning of " + key);

    o.add("ingredients", list(all.ingredients));
    if (shaped) {
      JsonObject pattern = new JsonObject();
      if (width > 0) pattern.addProperty("width", width);
      pattern.add("cells", cells);
      o.add("pattern", pattern);
    }
    o.add("results", list(all.results));
    if (all.container != null && !all.container.isEmpty()) o.add("container", all.container);
    if (all.tool != null && !all.tool.isEmpty()) o.add("tool", all.tool);
    if (all.time != null) o.addProperty("time", all.time);
    if (all.experience != null && all.experience.floatValue() != 0) o.addProperty("experience", all.experience);
    if (written.fluids.size() > 0) o.add("fluids", written.fluids);
    if (written.energy.size() > 0) o.add("energy", written.energy);
    if (written.other.size() > 0) o.add("other", written.other);
    boolean nothing = all.ingredients.isEmpty() || all.results.isEmpty();
    String read = nothing ? "no" : missing.isEmpty() ? "full" : "partly";
    o.addProperty("read", read);
    if (!missing.isEmpty()) o.add("missing", missing);
    if (nothing) o.addProperty("why", written.other.size() + written.fluids.size() + written.energy.size() == 0 && r.isSpecial() ? "computed from what lies in it" : broken != null ? broken.substring(0, Math.min(200, broken.length())) : (all.ingredients.isEmpty() ? "no item goes in" : "no item comes out") + (written.fluids.size() > 0 ? ", but a fluid is named" : ", as far as the names say"));
    count(r, read);
    return o;
  }

  /** Of the game's pattern of a crafting table, if a recipe is one or has one in it. 0: none */
  private static int width(Object r, int deep) {
    if (r instanceof ShapedRecipe s) return s.getWidth();
    if (r instanceof ShapedRecipePattern p) return p.width();
    if (deep > 0 && r instanceof Recipe<?>) for (Field f : r.getClass().getDeclaredFields()) {
      if (Modifier.isStatic(f.getModifiers()) || !(Recipe.class.isAssignableFrom(f.getType()) || f.getType() == ShapedRecipePattern.class)) continue;
      try {
        f.setAccessible(true);
        int w = width(f.get(r), deep - 1);
        if (w > 0) return w;
      } catch (ReflectiveOperationException | RuntimeException ignored) { } // closed to reflection
    }
    return 0;
  }

  @SuppressWarnings({"unchecked", "rawtypes"})
  private static ItemStack assemble(Recipe r) {
    return r instanceof CraftingRecipe ? r.assemble(CraftingInput.EMPTY) : r instanceof SmithingRecipe ? r.assemble(new SmithingRecipeInput(ItemStack.EMPTY, ItemStack.EMPTY, ItemStack.EMPTY)) : r.assemble(new SingleRecipeInput(ItemStack.EMPTY));
  }

  private void count(Recipe<?> r, String read) {
    JsonObject o = types.computeIfAbsent(r.getType(), k -> {
      JsonObject n = new JsonObject();
      for (String s : List.of("full", "partly", "no")) n.addProperty(s, 0);
      return n;
    });
    o.addProperty(read, o.get(read).getAsInt() + 1);
    classes.computeIfAbsent(r.getType(), k -> new HashSet<>()).add(r.getClass().getName().replace('.', '/'));
  }

  private static JsonArray list(List<JsonObject> all) {
    JsonArray a = new JsonArray();
    all.forEach(a::add);
    return a;
  }

  private static JsonObject ingredient(Ingredient i, int count) {
    JsonObject o = new JsonObject();
    JsonArray items = new JsonArray();
    i.items().map(h -> BuiltInRegistries.ITEM.getId(h.value())).distinct().forEach(items::add);
    o.add("items", items);
    if (count > 1) o.addProperty("count", count);
    return o;
  }

  private static JsonObject stack(ItemStack s) {
    JsonObject o = new JsonObject();
    o.addProperty("item", BuiltInRegistries.ITEM.getId(s.getItem()));
    o.addProperty("count", s.getCount());
    // what is left when it is used up: mostly what it came in, a bowl or a bottle
    var rest = s.getItem().getCraftingRemainder();
    if (rest != null) o.addProperty("remainder", BuiltInRegistries.ITEM.getId(rest.create().getItem()));
    return o;
  }

  // ---- values as objects: of a display or of the recipe itself ----

  private void java(Found f, String key, Object v) {
    String name = plain(key);
    if (v == null || IGNORED.matcher(name).matches()) return;
    if (v instanceof Optional<?> x) { java(f, key, x.orElse(null)); return; }
    if (v instanceof Number n) { number(f, name, n); return; }
    JsonArray items = items(v);
    if (CONTAINER.matcher(name).matches()) { if (items != null) f.container = items; }
    else if (TOOL.matcher(name).matches()) { if (items != null) f.tool = items; }
    else if (RESULT.matcher(name).matches()) { for (Object x : v instanceof Collection<?> c ? c : List.of(v)) result(f, x); }
    else if (INGREDIENT.matcher(name).matches()) {
      for (Object x : v instanceof Collection<?> c ? c : List.of(v)) {
        JsonArray one = items(x instanceof Optional<?> p ? p.orElse(null) : x);
        if (one == null || one.isEmpty()) continue;
        JsonObject o = new JsonObject();
        o.add("items", one);
        f.ingredients.add(o);
      }
    }
  }

  private static void number(Found f, String name, Number n) {
    if (TIME.matcher(name).matches()) f.time = n;
    else if (EXPERIENCE.matcher(name).matches()) f.experience = n;
  }

  private void result(Found f, Object v) {
    if (v instanceof ItemStackTemplate t) v = t.create();
    if (v instanceof ItemStack s) { if (!s.isEmpty()) f.results.add(stack(s)); }
    else if (v instanceof SlotDisplay d) { ItemStack s = d.resolveForFirstStack(context); if (!s.isEmpty()) f.results.add(stack(s)); }
  }

  private JsonArray items(Object v) {
    List<ItemStack> all;
    if (v instanceof Ingredient i) return ingredient(i, 1).getAsJsonArray("items");
    else if (v instanceof ItemStackTemplate t) all = List.of(t.create());
    else if (v instanceof ItemStack s) all = List.of(s);
    else if (v instanceof SlotDisplay d) all = d.resolveForStacks(context);
    else return null;
    JsonArray a = new JsonArray();
    all.stream().filter(s -> !s.isEmpty()).map(s -> BuiltInRegistries.ITEM.getId(s.getItem())).distinct().forEach(a::add);
    return a;
  }

  // ---- values as JSON, as a pack would write them ----

  @SuppressWarnings("unchecked")
  private void json(Found f, Recipe<?> r) {
    var codec = ((RecipeSerializer<Recipe<?>>) r.getSerializer()).codec().codec();
    JsonObject all = codec.encodeStart(ops, r).getOrThrow().getAsJsonObject();
    for (var e : all.entrySet()) {
      String name = plain(e.getKey());
      JsonElement v = e.getValue();
      if (IGNORED.matcher(name).matches()) continue;
      if (CONTAINER.matcher(name).matches()) { JsonObject s = stack(f, e.getKey(), v); if (s != null) { f.container = new JsonArray(); f.container.add(s.get("item")); } }
      else if (TOOL.matcher(name).matches()) { JsonObject i = ingredient(f, v); if (i != null) f.tool = i.getAsJsonArray("items"); else f.other.add(e.getKey(), v); }
      else if (FLUID.matcher(name).matches() || fluid(v)) f.fluids.add(e.getKey(), v);
      else if (v.isJsonPrimitive() && v.getAsJsonPrimitive().isNumber() && (TIME.matcher(name).matches() || EXPERIENCE.matcher(name).matches())) number(f, name, v.getAsNumber());
      else if (ENERGY.matcher(name).matches()) f.energy.add(e.getKey(), v);
      else if (RESULT.matcher(name).matches()) each(v, x -> { JsonObject s = stack(f, e.getKey(), x); if (s != null) f.results.add(s); else other(f, e.getKey(), x); });
      else if (INGREDIENT.matcher(name).matches()) each(v, x -> { JsonObject i = ingredient(f, x); if (i != null) f.ingredients.add(i); else other(f, e.getKey(), x); });
      else f.other.add(e.getKey(), v);
    }
  }

  private static void other(Found f, String key, JsonElement v) { (v.toString().contains("fluid") || fluid(v) ? f.fluids : f.other).add(key, v); }

  private static boolean fluid(JsonElement v) {
    if (v.isJsonObject()) return v.getAsJsonObject().has("id") && fluid(v.getAsJsonObject().get("id"));
    Identifier id = v.isJsonPrimitive() ? Identifier.tryParse(v.getAsString()) : null;
    return id != null && v.getAsString().contains(":") && BuiltInRegistries.FLUID.containsKey(id) && !BuiltInRegistries.ITEM.containsKey(id);
  }

  private static void each(JsonElement v, java.util.function.Consumer<JsonElement> f) {
    if (v.isJsonArray()) v.getAsJsonArray().forEach(f); else f.accept(v);
  }

  /** An item with a count, in any of the ways recipes write one: "id", {id, count}, {item: ..., chance}. */
  private static JsonObject stack(Found f, String name, JsonElement v) {
    if (v.isJsonPrimitive() && v.getAsJsonPrimitive().isString()) {
      Identifier id = Identifier.tryParse(v.getAsString());
      if (id == null || !BuiltInRegistries.ITEM.containsKey(id)) return null;
      return stack(new ItemStack(BuiltInRegistries.ITEM.getValue(id)));
    }
    if (!v.isJsonObject()) return null;
    JsonObject from = v.getAsJsonObject();
    JsonObject out = null;
    String used = null;
    for (String key : List.of("id", "item", "stack", "result", "output")) if (out == null && from.has(key)) { out = stack(f, name, from.get(key)); used = key; }
    if (out == null) return null;
    for (var e : from.entrySet()) {
      boolean number = e.getValue().isJsonPrimitive() && e.getValue().getAsJsonPrimitive().isNumber();
      if (e.getKey().equals(used)) continue;
      if (number && COUNT.matcher(plain(e.getKey())).matches()) out.addProperty("count", e.getValue().getAsInt());
      else if (number && CHANCE.matcher(plain(e.getKey())).matches()) { if (e.getValue().getAsFloat() != 1) out.addProperty("chance", e.getValue().getAsFloat()); }
      else f.other.add(name + "." + e.getKey(), e.getValue()); // may change how many there are
    }
    return out;
  }

  private JsonObject ingredient(Found f, JsonElement v) {
    Optional<Ingredient> plain = Ingredient.CODEC.parse(ops, v).result();
    if (plain.isPresent()) {
      if (v.isJsonObject()) f.special = true; // a kind of ingredient the loader or a mod added
      return ingredient(plain.get(), 1);
    }
    if (!v.isJsonObject()) return null;
    JsonObject from = v.getAsJsonObject();
    JsonObject out = null;
    for (String key : List.of("ingredient", "item", "items", "id", "tag")) if (out == null && from.has(key)) {
      JsonElement x = from.get(key);
      out = ingredient(f, key.equals("tag") && x.isJsonPrimitive() && !x.getAsString().startsWith("#") ? new JsonPrimitive("#" + x.getAsString()) : x);
    }
    if (out != null) for (var e : from.entrySet()) if (COUNT.matcher(plain(e.getKey())).matches()) out.add("count", e.getValue());
    return out;
  }

  private static String plain(String key) { return key.toLowerCase(Locale.ROOT).replaceAll("[^a-z]", ""); }

  // ---- where a type is made ----

  /**
   * The block of a type is what its recipes name as their station. Many mods leave that out: then
   * it is every block whose block entity holds the type or whose code mentions it or its recipes.
   */
  private void devices() {
    Map<RecipeType<?>, Set<String>> found = new HashMap<>();
    Map<RecipeType<?>, Set<String>> needs = new HashMap<>();
    for (Block block : BuiltInRegistries.BLOCK) {
      if (!(block instanceof EntityBlock maker)) continue;
      String id = BuiltInRegistries.BLOCK.getKey(block).toString();
      BlockEntity entity = null;
      try { entity = maker.newBlockEntity(BlockPos.ZERO, block.defaultBlockState()); } catch (Throwable ignored) { } // wants a world
      Set<RecipeType<?>> here = new HashSet<>();
      if (entity != null) held(entity, here);
      Code code = new Code();
      if (entity != null) code.read(entity.getClass());
      if (Dump.modded(BuiltInRegistries.BLOCK.getKey(block))) code.read(block.getClass());
      here.addAll(code.types);
      classes.forEach((type, names) -> { if (names.stream().anyMatch(n -> !n.startsWith("net/minecraft/") && code.classes.contains(n))) here.add(type); });
      for (RecipeType<?> type : here) {
        found.computeIfAbsent(type, k -> new TreeSet<>()).add(id);
        needs.computeIfAbsent(type, k -> new TreeSet<>()).addAll(code.needs);
      }
    }
    types.forEach((type, o) -> {
      Set<String> named = new TreeSet<>(stations.getOrDefault(type, Set.of()));
      // the game's answer for whoever does not say
      if (type != RecipeType.CRAFTING) named.remove("minecraft:crafting_table");
      Set<String> all = named.isEmpty() ? found.getOrDefault(type, Set.of()) : named;
      JsonArray devices = new JsonArray();
      all.forEach(devices::add);
      o.add("devices", devices);
      o.addProperty("devicesFrom", !named.isEmpty() ? "recipe" : all.isEmpty() ? "nothing" : "code");
      JsonArray words = new JsonArray();
      needs.getOrDefault(type, Set.of()).forEach(words::add);
      if (words.size() > 0) o.add("mentions", words);
    });
  }

  private static void held(Object v, Set<RecipeType<?>> out) {
    for (Class<?> c = v.getClass(); c != null && c != BlockEntity.class && c != Object.class; c = c.getSuperclass()) for (Field f : c.getDeclaredFields()) {
      if (Modifier.isStatic(f.getModifiers())) continue;
      try { f.setAccessible(true); type(f.get(v), out); } catch (Throwable ignored) { }
    }
  }

  private static void type(Object v, Set<RecipeType<?>> out) {
    if (v instanceof Supplier<?> s) v = s.get();
    if (v instanceof RecipeType<?> t && BuiltInRegistries.RECIPE_TYPE.getKey(t) != null) out.add(t);
  }

  /** What the classes of a block mention, read from their files. Nothing of them is run. */
  private static final class Code {
    private static final Pattern NEEDS = Pattern.compile("(?i).*(heat|energy|fluid|steam|mana|redstone|multiblock).*");
    final Set<RecipeType<?>> types = new HashSet<>();
    final Set<String> classes = new HashSet<>(), needs = new TreeSet<>();

    void read(Class<?> from) {
      for (Class<?> c = from; c != null && !c.getName().startsWith("java."); c = c.getSuperclass()) {
        // the game's own classes say something only about the game's own blocks
        if (c.getName().startsWith("net.minecraft.") && c != from) break;
        one(c);
        for (Class<?> inner : inner(c)) one(inner);
      }
    }

    private static Class<?>[] inner(Class<?> c) { try { return c.getDeclaredClasses(); } catch (Throwable e) { return new Class<?>[0]; } }

    private void one(Class<?> c) {
      try (var in = c.getClassLoader().getResourceAsStream(c.getName().replace('.', '/') + ".class")) {
        if (in == null) return;
        for (PoolEntry e : ClassFile.of().parse(in.readAllBytes()).constantPool()) {
          if (e instanceof ClassEntry k) classes.add(k.asInternalName());
          else if (e instanceof MemberRefEntry m) {
            var word = NEEDS.matcher(m.name().stringValue());
            if (word.matches() && !m.owner().asInternalName().startsWith("java/")) needs.add(word.group(1).toLowerCase(Locale.ROOT));
            if (e instanceof FieldRefEntry) field(c, m.owner().asInternalName().replace('/', '.'), m.name().stringValue(), m.type().stringValue());
          }
        }
      } catch (Throwable ignored) { } // no file for it
    }

    // the static fields registries keep their types in: the type itself or something that gives it
    private void field(Class<?> c, String owner, String name, String type) throws Exception {
      if (!type.startsWith("L")) return;
      Class<?> kind = Class.forName(type.substring(1, type.length() - 1).replace('/', '.'), false, c.getClassLoader());
      if (!RecipeType.class.isAssignableFrom(kind) && !Supplier.class.isAssignableFrom(kind)) return;
      try {
        Field f = Class.forName(owner, false, c.getClassLoader()).getDeclaredField(name);
        if (!Modifier.isStatic(f.getModifiers())) return;
        f.setAccessible(true);
        type(f.get(null), types);
      } catch (Throwable ignored) { }
    }
  }
}
