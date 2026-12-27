// What the bot eats, and how much of it is in the bag.

const FOODS = ['cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'cooked_salmon',
  'cooked_cod', 'cooked_rabbit', 'bread', 'baked_potato', 'golden_carrot', 'apple', 'carrot',
  'beef', 'porkchop', 'mutton', 'melon_slice', 'sweet_berries']

const foodCount = (ctx) => ctx.count(FOODS.filter((f) => !['beef', 'porkchop', 'mutton'].includes(f)))

module.exports = { FOODS, foodCount }
