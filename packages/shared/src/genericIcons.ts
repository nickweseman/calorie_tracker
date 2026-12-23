import type { FoodAttributes } from './attributes.ts';

export const GENERIC_ICON_CATEGORIES = [
  'fruit',
  'vegetable',
  'protein',
  'dairy',
  'grain',
  'drink',
  'snack',
  'condiment',
] as const;
export type GenericIconCategory = (typeof GENERIC_ICON_CATEGORIES)[number];

export const GENERIC_ICON_CATEGORY_LABELS: Record<GenericIconCategory, string> = {
  fruit: 'Fruit',
  vegetable: 'Vegetables',
  protein: 'Protein',
  dairy: 'Dairy',
  grain: 'Grains & Bread',
  drink: 'Drinks',
  snack: 'Meals & Snacks',
  condiment: 'Condiments & Oils',
};

export interface CuratedGenericIcon {
  slug: string;
  label: string;
  category: GenericIconCategory;
  keywords: readonly string[];
  /** Variety & search aliases for the browse/search picker (e.g. Honeycrisp, Hass, seedless). */
  aliases?: readonly string[];
  /** Words that disqualify this icon from auto-matching (false-friend exclusions). */
  exclude?: readonly string[];
  /** Local static SVG path served from apps/web/public/icons/food/<slug>.svg (zero CDN). */
  dataUrl: string;
}

interface RawIconDef {
  slug: string;
  label: string;
  category: GenericIconCategory;
  keywords: readonly string[];
  aliases?: readonly string[];
  exclude?: readonly string[];
}

/** Words that indicate a fruit name is just a flavor inside another food (yogurt, bar, pie, etc.). */
const FRUIT_FLAVOR_EXCLUDES = [
  'yogurt',
  'yoghurt',
  'skyr',
  'kefir',
  'smoothie',
  'shake',
  'juice',
  'jam',
  'jelly',
  'preserves',
  'marmalade',
  'syrup',
  'vinegar',
  'sauce',
  'pie',
  'cake',
  'muffin',
  'bread',
  'cookie',
  'donut',
  'doughnut',
  'pastry',
  'candy',
  'gummy',
  'gummies',
  'ice cream',
  'sorbet',
  'gelato',
  'oatmeal',
  'cereal',
  'granola',
  'bar',
  'protein bar',
  'tea',
  'soda',
  'seltzer',
  'water',
  'beer',
  'wine',
  'cider',
  'pancake',
  'waffle',
  'dressing',
  'vinaigrette',
] as const;

const RAW_ICONS: readonly RawIconDef[] = [
  /* ================================================================= FRUIT */
  {
    slug: 'watermelon',
    label: 'Watermelon',
    category: 'fruit',
    keywords: ['watermelon', 'watermelons'],
    aliases: ['seedless watermelon', 'seedless', 'melon'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'cantaloupe',
    label: 'Cantaloupe',
    category: 'fruit',
    keywords: ['cantaloupe', 'cantaloupes', 'muskmelon', 'rockmelon'],
    aliases: ['melon', 'orange melon'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'honeydew',
    label: 'Honeydew',
    category: 'fruit',
    keywords: ['honeydew', 'honeydew melon'],
    aliases: ['green melon', 'melon'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'pineapple',
    label: 'Pineapple',
    category: 'fruit',
    keywords: ['pineapple', 'pineapples'],
    aliases: ['golden pineapple', 'pineapple chunks', 'pineapple rings'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'mango',
    label: 'Mango',
    category: 'fruit',
    keywords: ['mango', 'mangoes', 'mangos'],
    aliases: ['ataulfo', 'kent mango', 'tommy atkins'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'salsa', 'chutney'],
  },
  {
    slug: 'peach',
    label: 'Peach',
    category: 'fruit',
    keywords: ['peach', 'peaches'],
    aliases: ['yellow peach', 'white peach', 'freestone'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'nectarine',
    label: 'Nectarine',
    category: 'fruit',
    keywords: ['nectarine', 'nectarines'],
    aliases: ['white nectarine', 'yellow nectarine'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'plum',
    label: 'Plum',
    category: 'fruit',
    keywords: ['plum', 'plums', 'pluot', 'prune', 'prunes'],
    aliases: ['black plum', 'red plum', 'dried plum'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'pear',
    label: 'Pear',
    category: 'fruit',
    keywords: ['pear', 'pears'],
    aliases: ['bartlett', 'anjou', 'bosc', 'asian pear'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'kiwi',
    label: 'Kiwi',
    category: 'fruit',
    keywords: ['kiwi', 'kiwis', 'kiwifruit'],
    aliases: ['golden kiwi', 'sungold', 'green kiwi'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'grapes',
    label: 'Red Grapes',
    category: 'fruit',
    keywords: ['red grape', 'red grapes', 'purple grape', 'purple grapes', 'concord grape', 'grape', 'grapes'],
    aliases: ['cotton candy grapes', 'seedless grapes', 'table grapes'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'green grape', 'green grapes', 'white grape', 'grapefruit'],
  },
  {
    slug: 'green_grapes',
    label: 'Green Grapes',
    category: 'fruit',
    keywords: ['green grape', 'green grapes', 'white grape', 'white grapes'],
    aliases: ['thompson seedless', 'seedless green grapes'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'grapefruit'],
  },
  {
    slug: 'strawberry',
    label: 'Strawberry',
    category: 'fruit',
    keywords: ['strawberry', 'strawberries'],
    aliases: ['fresh strawberries', 'berry'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'blueberry',
    label: 'Blueberry',
    category: 'fruit',
    keywords: ['blueberry', 'blueberries'],
    aliases: ['wild blueberries', 'berry'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'raspberry',
    label: 'Raspberry',
    category: 'fruit',
    keywords: ['raspberry', 'raspberries'],
    aliases: ['red raspberries', 'berry'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'blackberry',
    label: 'Blackberry',
    category: 'fruit',
    keywords: ['blackberry', 'blackberries'],
    aliases: ['fresh blackberries', 'berry'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'berries',
    label: 'Mixed Berries',
    category: 'fruit',
    keywords: ['mixed berries', 'mixed berry', 'triple berry', 'berry blend', 'berries'],
    aliases: ['frozen berries'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'cherry',
    label: 'Cherry',
    category: 'fruit',
    keywords: ['cherry', 'cherries'],
    aliases: ['bing cherry', 'rainier cherry', 'tart cherry', 'sweet cherry'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'tomato', 'tomatoes', 'cola', 'coke', 'pepsi'],
  },
  {
    slug: 'orange',
    label: 'Orange',
    category: 'fruit',
    keywords: ['orange', 'oranges', 'navel orange', 'blood orange', 'valencia orange'],
    aliases: ['citrus', 'navel', 'cara cara'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'chicken', 'pepper', 'peppers', 'bell pepper', 'cheese', 'cheddar', 'carrot'],
  },
  {
    slug: 'clementine',
    label: 'Clementine / Mandarin',
    category: 'fruit',
    keywords: ['clementine', 'clementines', 'mandarin', 'mandarins', 'tangerine', 'tangerines', 'satsuma', 'cuties', 'halos'],
    aliases: ['citrus', 'easy peel', 'sumo citrus'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'grapefruit',
    label: 'Grapefruit',
    category: 'fruit',
    keywords: ['grapefruit', 'grapefruits', 'pomelo'],
    aliases: ['ruby red', 'pink grapefruit', 'citrus'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'lemon',
    label: 'Lemon',
    category: 'fruit',
    keywords: ['lemon', 'lemons'],
    aliases: ['meyer lemon', 'citrus'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'pepper', 'chicken', 'herb', 'garlic', 'curd', 'lemonade'],
  },
  {
    slug: 'lime',
    label: 'Lime',
    category: 'fruit',
    keywords: ['lime', 'limes'],
    aliases: ['key lime', 'persian lime', 'citrus'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'cilantro', 'chicken', 'chip', 'chips', 'tortilla', 'limeade'],
  },
  {
    slug: 'apple',
    label: 'Red Apple',
    category: 'fruit',
    keywords: ['apple', 'apples', 'honeycrisp', 'gala', 'fuji', 'pink lady', 'red delicious', 'cosmic crisp', 'envy apple', 'ambrosia apple'],
    aliases: ['honeycrisp', 'gala', 'fuji', 'pink lady', 'mcintosh', 'braeburn', 'cortland', 'jazz'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'granny smith', 'green apple', 'pineapple', 'applesauce', 'apple sauce'],
  },
  {
    slug: 'green_apple',
    label: 'Green Apple',
    category: 'fruit',
    keywords: ['green apple', 'green apples', 'granny smith'],
    aliases: ['tart apple', 'crisp green apple'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'banana',
    label: 'Banana',
    category: 'fruit',
    keywords: ['banana', 'bananas', 'plantain', 'plantains'],
    aliases: ['cavendish', 'ripe banana'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'banana bread', 'pudding', 'pepper', 'peppers', 'chips', 'chip'],
  },
  {
    slug: 'avocado',
    label: 'Avocado',
    category: 'fruit',
    keywords: ['avocado', 'avocados'],
    aliases: ['hass', 'hass avocado'],
    exclude: ['oil', 'avocado oil', 'mayo', 'mayonnaise', 'guacamole', 'toast'],
  },
  {
    slug: 'coconut',
    label: 'Coconut',
    category: 'fruit',
    keywords: ['coconut', 'coconuts', 'shredded coconut'],
    aliases: ['coconut flakes'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'milk', 'oil', 'cream', 'amino', 'aminos', 'flour', 'sugar'],
  },
  {
    slug: 'pomegranate',
    label: 'Pomegranate',
    category: 'fruit',
    keywords: ['pomegranate', 'pomegranates', 'pomegranate arils', 'pomegranate seeds'],
    aliases: ['arils'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'fig',
    label: 'Fig',
    category: 'fruit',
    keywords: ['fig', 'figs'],
    aliases: ['black mission fig', 'dried figs'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'newton', 'newtons'],
  },
  {
    slug: 'date',
    label: 'Date',
    category: 'fruit',
    keywords: ['medjool date', 'medjool dates', 'deglet noor', 'pitted dates', 'dried dates', 'dates'],
    aliases: ['medjool', 'date fruit'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'raisin',
    label: 'Raisins',
    category: 'fruit',
    keywords: ['raisin', 'raisins', 'golden raisins', 'sultanas'],
    aliases: ['dried grapes'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'bran'],
  },
  {
    slug: 'dried_cranberry',
    label: 'Dried Cranberries',
    category: 'fruit',
    keywords: ['dried cranberry', 'dried cranberries', 'craisin', 'craisins', 'cranberry', 'cranberries'],
    aliases: ['craisins', 'sweetened dried cranberries'],
    exclude: [...FRUIT_FLAVOR_EXCLUDES, 'sauce', 'relish'],
  },
  {
    slug: 'dragon_fruit',
    label: 'Dragon Fruit',
    category: 'fruit',
    keywords: ['dragon fruit', 'dragonfruit', 'pitaya'],
    aliases: ['pitahaya'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'papaya',
    label: 'Papaya',
    category: 'fruit',
    keywords: ['papaya', 'papayas'],
    aliases: ['maradol papaya'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'passion_fruit',
    label: 'Passion Fruit',
    category: 'fruit',
    keywords: ['passion fruit', 'passionfruit', 'maracuya'],
    aliases: ['lilikoi'],
    exclude: FRUIT_FLAVOR_EXCLUDES,
  },
  {
    slug: 'olive',
    label: 'Olives',
    category: 'fruit',
    keywords: ['olive', 'olives', 'kalamata', 'black olives', 'green olives'],
    aliases: ['castelvetrano'],
    exclude: ['oil', 'olive oil', 'bread', 'loaf'],
  },

  /* ============================================================= VEGETABLE */
  {
    slug: 'broccoli',
    label: 'Broccoli',
    category: 'vegetable',
    keywords: ['broccoli', 'broccolini'],
    aliases: ['broccoli florets', 'broccoli crowns'],
    exclude: ['soup', 'cheddar'],
  },
  {
    slug: 'cauliflower',
    label: 'Cauliflower',
    category: 'vegetable',
    keywords: ['cauliflower', 'riced cauliflower', 'cauliflower rice'],
    aliases: ['cauliflower florets'],
    exclude: ['pizza', 'crust'],
  },
  {
    slug: 'brussels_sprouts',
    label: 'Brussels Sprouts',
    category: 'vegetable',
    keywords: ['brussels sprout', 'brussels sprouts', 'brussel sprout', 'brussel sprouts'],
  },
  {
    slug: 'asparagus',
    label: 'Asparagus',
    category: 'vegetable',
    keywords: ['asparagus'],
    aliases: ['asparagus spears'],
  },
  {
    slug: 'spinach',
    label: 'Spinach',
    category: 'vegetable',
    keywords: ['spinach', 'baby spinach'],
    exclude: ['dip', 'tortilla', 'wrap', 'pasta'],
  },
  {
    slug: 'kale',
    label: 'Kale',
    category: 'vegetable',
    keywords: ['kale', 'baby kale', 'lacinato kale'],
  },
  {
    slug: 'lettuce',
    label: 'Lettuce',
    category: 'vegetable',
    keywords: ['lettuce', 'romaine', 'iceberg lettuce', 'butter lettuce', 'spring mix', 'arugula'],
    aliases: ['mixed greens'],
  },
  {
    slug: 'leafy_green',
    label: 'Greens / Cabbage',
    category: 'vegetable',
    keywords: ['bok choy', 'chard', 'swiss chard', 'collard greens', 'cabbage', 'napa cabbage', 'greens'],
  },
  {
    slug: 'salad',
    label: 'Salad',
    category: 'vegetable',
    keywords: ['salad', 'caesar salad', 'garden salad', 'cobb salad', 'greek salad'],
    exclude: ['dressing', 'chicken salad', 'tuna salad', 'egg salad', 'potato salad', 'pasta salad', 'fruit salad'],
  },
  {
    slug: 'coleslaw',
    label: 'Coleslaw',
    category: 'vegetable',
    keywords: ['coleslaw', 'cole slaw', 'slaw'],
  },
  {
    slug: 'carrot',
    label: 'Carrot',
    category: 'vegetable',
    keywords: ['carrot', 'carrots', 'baby carrots'],
    exclude: ['cake', 'muffin', 'juice'],
  },
  {
    slug: 'celery',
    label: 'Celery',
    category: 'vegetable',
    keywords: ['celery', 'celery stalks'],
    exclude: ['salt', 'seed', 'soup'],
  },
  {
    slug: 'cucumber',
    label: 'Cucumber',
    category: 'vegetable',
    keywords: ['cucumber', 'cucumbers', 'english cucumber', 'persian cucumber'],
  },
  {
    slug: 'pickle',
    label: 'Pickle',
    category: 'vegetable',
    keywords: ['pickle', 'pickles', 'dill pickle', 'dill pickles', 'gherkin', 'cornichon', 'pickle spears', 'pickle chips'],
    aliases: ['kosher dill', 'bread and butter pickles'],
  },
  {
    slug: 'zucchini',
    label: 'Zucchini / Squash',
    category: 'vegetable',
    keywords: ['zucchini', 'courgette', 'yellow squash', 'summer squash', 'squash'],
    exclude: ['bread', 'muffin'],
  },
  {
    slug: 'tomato',
    label: 'Tomato',
    category: 'vegetable',
    keywords: ['tomato', 'tomatoes', 'cherry tomatoes', 'grape tomatoes', 'roma tomato'],
    exclude: ['sauce', 'soup', 'paste', 'ketchup', 'salsa', 'juice', 'bisque'],
  },
  {
    slug: 'bell_pepper',
    label: 'Bell Pepper',
    category: 'vegetable',
    keywords: ['bell pepper', 'bell peppers', 'sweet pepper', 'red pepper', 'green pepper', 'yellow pepper', 'orange pepper', 'mini peppers'],
    exclude: ['black pepper', 'pepperoni', 'dr pepper', 'sauce', 'flakes', 'hummus', 'soup', 'dip', 'jelly'],
  },
  {
    slug: 'hot_pepper',
    label: 'Chili / Jalapeño',
    category: 'vegetable',
    keywords: ['jalapeno', 'jalapeño', 'chili pepper', 'serrano', 'habanero', 'poblano', 'hot pepper'],
    exclude: ['poppers', 'chips', 'cheese', 'sauce'],
  },
  {
    slug: 'onion',
    label: 'Onion',
    category: 'vegetable',
    keywords: ['onion', 'onions', 'red onion', 'yellow onion', 'white onion', 'sweet onion', 'shallot', 'scallion', 'green onion'],
    exclude: ['rings', 'soup', 'dip', 'powder', 'bagel', 'sour cream'],
  },
  {
    slug: 'garlic',
    label: 'Garlic',
    category: 'vegetable',
    keywords: ['garlic', 'garlic clove', 'garlic cloves', 'minced garlic'],
    exclude: ['bread', 'knot', 'knots', 'sauce', 'butter', 'powder', 'salt', 'chicken', 'shrimp'],
  },
  {
    slug: 'mushroom',
    label: 'Mushroom',
    category: 'vegetable',
    keywords: ['mushroom', 'mushrooms', 'portobello', 'cremini', 'shiitake', 'button mushrooms'],
    exclude: ['soup', 'sauce', 'burger', 'pizza'],
  },
  {
    slug: 'corn',
    label: 'Corn',
    category: 'vegetable',
    keywords: ['corn', 'sweet corn', 'corn on the cob', 'corn kernels'],
    exclude: ['tortilla', 'chip', 'chips', 'bread', 'cornbread', 'syrup', 'flakes', 'popcorn', 'starch', 'corned beef', 'dog'],
  },
  {
    slug: 'potato',
    label: 'Potato',
    category: 'vegetable',
    keywords: ['potato', 'potatoes', 'russet potato', 'yukon gold', 'red potato', 'baked potato', 'mashed potatoes', 'mashed potato', 'hash brown', 'hash browns'],
    exclude: ['sweet potato', 'chips', 'chip', 'salad', 'soup', 'fries'],
  },
  {
    slug: 'sweet_potato',
    label: 'Sweet Potato',
    category: 'vegetable',
    keywords: ['sweet potato', 'sweet potatoes', 'yam', 'yams'],
    exclude: ['pie', 'chips', 'fries'],
  },
  {
    slug: 'eggplant',
    label: 'Eggplant',
    category: 'vegetable',
    keywords: ['eggplant', 'aubergine'],
  },
  {
    slug: 'pea_pod',
    label: 'Peas / Edamame',
    category: 'vegetable',
    keywords: ['peas', 'green peas', 'snap peas', 'snow peas', 'edamame', 'green beans', 'green bean', 'string beans'],
    aliases: ['sugar snap peas', 'shelled edamame'],
    exclude: ['protein', 'soup'],
  },
  {
    slug: 'beans',
    label: 'Beans',
    category: 'vegetable',
    keywords: ['black beans', 'black bean', 'pinto beans', 'kidney beans', 'navy beans', 'cannellini', 'refried beans', 'baked beans', 'beans'],
    exclude: ['hummus', 'green bean', 'green beans', 'coffee', 'jelly', 'vanilla', 'string bean', 'edamame', 'soup', 'burrito', 'chili'],
  },
  {
    slug: 'chickpea',
    label: 'Chickpeas',
    category: 'vegetable',
    keywords: ['chickpea', 'chickpeas', 'garbanzo', 'garbanzo beans'],
    exclude: ['hummus', 'pasta', 'flour'],
  },
  {
    slug: 'lentil',
    label: 'Lentils',
    category: 'vegetable',
    keywords: ['lentil', 'lentils'],
    exclude: ['soup', 'pasta'],
  },
  {
    slug: 'ginger',
    label: 'Ginger',
    category: 'vegetable',
    keywords: ['ginger', 'fresh ginger', 'ginger root'],
    exclude: ['ale', 'beer', 'bread', 'cookie', 'snap', 'tea'],
  },
  {
    slug: 'basil',
    label: 'Basil',
    category: 'vegetable',
    keywords: ['basil', 'fresh basil'],
    exclude: ['pesto', 'tomato', 'sauce', 'pizza'],
  },
  {
    slug: 'cilantro',
    label: 'Cilantro',
    category: 'vegetable',
    keywords: ['cilantro', 'coriander'],
    exclude: ['rice', 'dressing', 'salsa'],
  },
  {
    slug: 'parsley',
    label: 'Parsley',
    category: 'vegetable',
    keywords: ['parsley'],
  },
  {
    slug: 'mint',
    label: 'Mint',
    category: 'vegetable',
    keywords: ['mint', 'peppermint', 'spearmint'],
    exclude: ['chocolate', 'ice cream', 'tea', 'gum', 'candy', 'chip'],
  },
  {
    slug: 'rosemary',
    label: 'Rosemary',
    category: 'vegetable',
    keywords: ['rosemary'],
    exclude: ['bread', 'cracker', 'crackers', 'chicken', 'potato'],
  },
  {
    slug: 'thyme',
    label: 'Thyme',
    category: 'vegetable',
    keywords: ['thyme'],
  },
  {
    slug: 'oregano',
    label: 'Oregano',
    category: 'vegetable',
    keywords: ['oregano'],
  },

  /* =============================================================== PROTEIN */
  {
    slug: 'chicken_breast',
    label: 'Chicken Breast',
    category: 'protein',
    keywords: ['chicken breast', 'chicken', 'rotisserie chicken', 'canned chicken', 'grilled chicken', 'baked chicken', 'chicken tender', 'chicken tenders', 'chicken thigh', 'chicken thighs', 'poultry'],
    aliases: ['kirkland chicken', 'chicken strips', 'breaded chicken'],
    exclude: ['wing', 'wings', 'drumstick', 'soup', 'broth', 'stock', 'sandwich', 'burger', 'nugget', 'burrito', 'taco', 'pizza', 'pasta', 'ramen', 'salad', 'curry', 'pot pie'],
  },
  {
    slug: 'chicken_wing',
    label: 'Chicken Wings',
    category: 'protein',
    keywords: ['chicken wing', 'chicken wings', 'buffalo wings', 'hot wings', 'wings'],
  },
  {
    slug: 'poultry_leg',
    label: 'Drumstick / Leg',
    category: 'protein',
    keywords: ['drumstick', 'drumsticks', 'chicken leg', 'turkey leg'],
  },
  {
    slug: 'turkey',
    label: 'Turkey',
    category: 'protein',
    keywords: ['turkey', 'turkey breast', 'deli turkey', 'roast turkey', 'smoked turkey'],
    exclude: ['ground turkey', 'bacon', 'sausage', 'sandwich', 'burger', 'chili', 'meatball'],
  },
  {
    slug: 'steak',
    label: 'Steak',
    category: 'protein',
    keywords: ['steak', 'ribeye', 'sirloin', 'filet mignon', 'strip steak', 'flank steak', 'skirt steak', 't-bone', 'tri-tip'],
    exclude: ['cheese', 'cheesesteak', 'sauce', 'burrito', 'taco', 'bowl'],
  },
  {
    slug: 'beef',
    label: 'Beef',
    category: 'protein',
    keywords: ['beef', 'roast beef', 'brisket', 'corned beef', 'beef jerky', 'jerky', 'carne asada', 'pot roast'],
    exclude: ['ground beef', 'broth', 'stock', 'soup', 'stew', 'burger', 'burrito', 'taco', 'noodle', 'ramen'],
  },
  {
    slug: 'ground_beef',
    label: 'Ground Meat / Patty',
    category: 'protein',
    keywords: ['ground beef', 'ground turkey', 'ground chicken', 'ground pork', 'hamburger patty', 'beef patty', 'turkey patty', 'burger patty'],
  },
  {
    slug: 'meatball',
    label: 'Meatballs',
    category: 'protein',
    keywords: ['meatball', 'meatballs'],
  },
  {
    slug: 'meat_on_bone',
    label: 'Ribs / Roast',
    category: 'protein',
    keywords: ['ribs', 'baby back ribs', 'short ribs', 'prime rib'],
  },
  {
    slug: 'pork',
    label: 'Pork',
    category: 'protein',
    keywords: ['pork', 'pork chop', 'pork chops', 'pork tenderloin', 'pulled pork', 'carnitas', 'pork loin'],
    exclude: ['rinds', 'bacon', 'ham', 'sausage', 'burrito', 'taco'],
  },
  {
    slug: 'ham',
    label: 'Ham / Deli Meat',
    category: 'protein',
    keywords: ['ham', 'deli ham', 'prosciutto', 'canadian bacon', 'salami', 'pepperoni', 'bologna', 'pastrami'],
    exclude: ['hamburger', 'sandwich', 'pizza', 'soup'],
  },
  {
    slug: 'bacon',
    label: 'Bacon',
    category: 'protein',
    keywords: ['bacon', 'turkey bacon', 'pork bacon'],
    exclude: ['bits', 'burger', 'cheeseburger', 'sandwich', 'wrap', 'salad', 'ranch'],
  },
  {
    slug: 'sausage',
    label: 'Sausage',
    category: 'protein',
    keywords: ['sausage', 'bratwurst', 'kielbasa', 'chorizo', 'italian sausage', 'breakfast sausage', 'andouille'],
    exclude: ['pizza', 'biscuit', 'muffin', 'mcmuffin', 'burrito'],
  },
  {
    slug: 'lamb',
    label: 'Lamb',
    category: 'protein',
    keywords: ['lamb', 'lamb chop', 'lamb chops', 'gyro'],
  },
  {
    slug: 'tuna',
    label: 'Tuna / Canned Fish',
    category: 'protein',
    keywords: ['tuna', 'canned tuna', 'albacore', 'skipjack', 'sardine', 'sardines', 'mackerel', 'anchovy', 'anchovies', 'herring', 'kippers', 'canned fish'],
    aliases: ['starkist', 'bumble bee', 'wild planet', 'canned salmon'],
  },
  {
    slug: 'salmon',
    label: 'Salmon',
    category: 'protein',
    keywords: ['salmon', 'smoked salmon', 'lox', 'sockeye', 'atlantic salmon'],
  },
  {
    slug: 'fish',
    label: 'Fish',
    category: 'protein',
    keywords: ['cod', 'tilapia', 'halibut', 'trout', 'mahi', 'mahi mahi', 'haddock', 'catfish', 'bass', 'snapper', 'flounder', 'pollock', 'whitefish', 'fish fillet', 'fish'],
    exclude: ['tuna', 'salmon', 'sardine', 'mackerel', 'sauce', 'oil', 'cracker', 'goldfish', 'swedish fish', 'sticks'],
  },
  {
    slug: 'shrimp',
    label: 'Shrimp / Prawns',
    category: 'protein',
    keywords: ['shrimp', 'prawns', 'prawn'],
  },
  {
    slug: 'crab',
    label: 'Crab',
    category: 'protein',
    keywords: ['crab', 'crab meat', 'imitation crab', 'crab cake'],
  },
  {
    slug: 'lobster',
    label: 'Lobster',
    category: 'protein',
    keywords: ['lobster', 'crawfish', 'crayfish'],
  },
  {
    slug: 'oyster',
    label: 'Oysters / Clams',
    category: 'protein',
    keywords: ['oyster', 'oysters', 'clam', 'clams', 'mussel', 'mussels', 'scallop', 'scallops'],
    exclude: ['sauce', 'cracker', 'crackers'],
  },
  {
    slug: 'squid',
    label: 'Squid / Calamari',
    category: 'protein',
    keywords: ['squid', 'calamari', 'octopus'],
  },
  {
    slug: 'egg',
    label: 'Egg',
    category: 'protein',
    keywords: ['egg', 'eggs', 'hard boiled egg', 'boiled egg', 'egg white', 'egg whites', 'liquid egg whites', 'poached egg'],
    exclude: ['eggplant', 'eggnog', 'noodle', 'noodles', 'roll', 'mcmuffin', 'sandwich', 'burrito', 'salad', 'fried egg', 'scrambled'],
  },
  {
    slug: 'fried_egg',
    label: 'Fried / Scrambled Egg',
    category: 'protein',
    keywords: ['fried egg', 'scrambled egg', 'scrambled eggs', 'omelet', 'omelette', 'frittata', 'over easy', 'sunny side up'],
  },
  {
    slug: 'tofu',
    label: 'Tofu / Tempeh',
    category: 'protein',
    keywords: ['tofu', 'tempeh', 'seitan'],
  },
  {
    slug: 'protein_shake',
    label: 'Protein Shake / Whey',
    category: 'protein',
    keywords: ['whey', 'whey protein', 'protein powder', 'protein shake', 'casein', 'protein isolate', 'premier protein', 'fairlife core power', 'core power', 'muscle milk', 'fairlife nutrition plan'],
    aliases: ['optimum nutrition', 'gold standard', 'dymatize', 'isopure', 'collagen'],
  },
  {
    slug: 'protein_bar',
    label: 'Protein Bar',
    category: 'protein',
    keywords: ['protein bar', 'quest bar', 'built bar', 'built puff', 'barebells', 'rxbar', 'clif bar', 'kind bar', 'granola bar', 'pure protein', 'think bar', 'one bar', 'david bar'],
    aliases: ['fiber one bar', 'nature valley'],
  },

  /* ================================================================= DAIRY */
  {
    slug: 'cottage_cheese',
    label: 'Cottage Cheese',
    category: 'dairy',
    keywords: ['cottage cheese', 'ricotta', 'ricotta cheese'],
    aliases: ['good culture', 'daisy cottage cheese', 'great value cottage cheese'],
  },
  {
    slug: 'yogurt',
    label: 'Yogurt',
    category: 'dairy',
    keywords: ['yogurt', 'yoghurt', 'greek yogurt', 'skyr', 'kefir', 'oikos', 'chobani', 'fage', 'two good', 'siggi', 'ratio yogurt', 'icelandic provisions'],
    aliases: ['plain greek yogurt', 'nonfat greek yogurt', 'strawberry yogurt', 'vanilla yogurt'],
  },
  {
    slug: 'milk',
    label: 'Milk',
    category: 'dairy',
    keywords: ['milk', 'whole milk', 'skim milk', '2% milk', '1% milk', 'fairlife', 'almond milk', 'oat milk', 'soy milk', 'coconut milk', 'buttermilk'],
    exclude: ['chocolate', 'milkshake', 'powder', 'muscle milk', 'condensed', 'evaporated', 'half and half', 'half & half'],
  },
  {
    slug: 'half_and_half',
    label: 'Half & Half / Creamer',
    category: 'dairy',
    keywords: ['half and half', 'half & half', 'half-and-half', 'coffee creamer', 'creamer', 'heavy cream', 'heavy whipping cream', 'whipping cream', 'light cream'],
    aliases: ['land o lakes', 'international delight', 'coffee mate', 'nutpods'],
  },
  {
    slug: 'cream',
    label: 'Whipped / Sour Cream',
    category: 'dairy',
    keywords: ['sour cream', 'whipped cream', 'cool whip', 'creme fraiche', 'crème fraîche', 'cream cheese'],
    exclude: ['ice cream', 'cream of', 'creamer', 'onion', 'chips'],
  },
  {
    slug: 'cheese',
    label: 'Cheese',
    category: 'dairy',
    keywords: ['cheese', 'cheddar', 'mozzarella', 'parmesan', 'swiss', 'provolone', 'feta', 'gouda', 'brie', 'monterey jack', 'pepper jack', 'american cheese', 'string cheese', 'babybel', 'colby', 'muenster', 'queso', 'blue cheese', 'goat cheese'],
    exclude: ['cottage cheese', 'cream cheese', 'cheesecake', 'cheeseburger', 'mac and cheese', 'macaroni and cheese', 'grilled cheese', 'pizza', 'cheez-it', 'cheetos', 'cracker', 'crackers', 'dip', 'dressing', 'sauce', 'soup'],
  },
  {
    slug: 'butter',
    label: 'Butter',
    category: 'dairy',
    keywords: ['butter', 'salted butter', 'unsalted butter', 'ghee', 'margarine', 'kerrygold'],
    exclude: ['peanut butter', 'almond butter', 'cashew butter', 'sunflower butter', 'nut butter', 'cookie butter', 'apple butter', 'buttermilk', 'butterscotch', 'butternut', 'popcorn', 'cracker', 'bread'],
  },

  /* ========================================================= GRAINS & BREAD */
  {
    slug: 'oats',
    label: 'Oats / Oatmeal',
    category: 'grain',
    keywords: ['oats', 'oatmeal', 'rolled oats', 'steel cut oats', 'instant oats', 'overnight oats', 'porridge', 'muesli'],
    exclude: ['milk', 'cookie', 'cookies', 'bar', 'bread'],
  },
  {
    slug: 'cereal_bowl',
    label: 'Cereal / Granola',
    category: 'grain',
    keywords: ['cereal', 'granola', 'cheerios', 'corn flakes', 'bran flakes', 'raisin bran', 'special k', 'magic spoon', 'cataline crunch', 'kashi', 'grits', 'cream of wheat'],
    exclude: ['bar'],
  },
  {
    slug: 'rice',
    label: 'Rice',
    category: 'grain',
    keywords: ['rice', 'white rice', 'brown rice', 'jasmine rice', 'basmati rice', 'wild rice', 'fried rice', 'cauliflower rice'],
    exclude: ['cake', 'cakes', 'cracker', 'crackers', 'krispies', 'pudding', 'vinegar', 'noodle', 'noodles', 'paper', 'milk', 'curry'],
  },
  {
    slug: 'rice_bowl',
    label: 'Rice Bowl',
    category: 'grain',
    keywords: ['rice bowl', 'poke bowl', 'burrito bowl', 'grain bowl', 'teriyaki bowl'],
  },
  {
    slug: 'rice_ball',
    label: 'Onigiri / Rice Ball',
    category: 'grain',
    keywords: ['onigiri', 'rice ball', 'musubi'],
  },
  {
    slug: 'rice_cracker',
    label: 'Rice Cake / Cracker',
    category: 'grain',
    keywords: ['rice cake', 'rice cakes', 'rice cracker', 'rice crackers', 'cracker', 'crackers', 'triscuit', 'wheat thins', 'saltines', 'ritz', 'cheez-it', 'goldfish'],
  },
  {
    slug: 'quinoa',
    label: 'Quinoa / Grains',
    category: 'grain',
    keywords: ['quinoa', 'farro', 'barley', 'couscous', 'bulgur', 'millet', 'buckwheat'],
  },
  {
    slug: 'bread',
    label: 'Bread / Toast',
    category: 'grain',
    keywords: ['bread', 'toast', 'sourdough', 'brioche', 'rye bread', 'wheat bread', 'white bread', 'multigrain', 'ezekiel', 'dave\'s killer', 'english muffin', 'bun', 'buns', 'roll', 'rolls', 'ciabatta', 'focaccia', 'cornbread'],
    aliases: ['keto bread', 'low carb bread', 'sandwich bread', 'texas toast'],
    exclude: ['breaded', 'breadcrumbs', 'bread crumbs', 'banana bread', 'gingerbread', 'shortbread', 'flatbread', 'french toast', 'garlic bread', 'sandwich', 'chicken', 'pork', 'fish', 'shrimp'],
  },
  {
    slug: 'bagel',
    label: 'Bagel',
    category: 'grain',
    keywords: ['bagel', 'bagels', 'everything bagel', 'bagel thin'],
  },
  {
    slug: 'croissant',
    label: 'Croissant',
    category: 'grain',
    keywords: ['croissant', 'croissants'],
  },
  {
    slug: 'baguette',
    label: 'Baguette / Sub Roll',
    category: 'grain',
    keywords: ['baguette', 'french bread', 'italian bread', 'hoagie', 'sub roll', 'breadstick', 'breadsticks', 'garlic bread'],
  },
  {
    slug: 'tortilla',
    label: 'Tortilla / Wrap',
    category: 'grain',
    keywords: ['tortilla', 'tortillas', 'carb balance', 'low carb tortilla', 'flour tortilla', 'corn tortilla', 'wrap', 'lavash'],
    aliases: ['mission carb balance', 'la banderita', 'xtreme wellness'],
    exclude: ['chips', 'chip', 'soup'],
  },
  {
    slug: 'flatbread',
    label: 'Flatbread / Pita / Naan',
    category: 'grain',
    keywords: ['flatbread', 'pita', 'naan', 'roti', 'chapati', 'arepa'],
    exclude: ['chips', 'chip'],
  },
  {
    slug: 'pancakes',
    label: 'Pancakes',
    category: 'grain',
    keywords: ['pancake', 'pancakes', 'flapjack', 'flapjacks', 'kodiak cakes', 'crepe', 'crepes'],
    exclude: ['syrup'],
  },
  {
    slug: 'waffle',
    label: 'Waffle',
    category: 'grain',
    keywords: ['waffle', 'waffles', 'eggo'],
    exclude: ['cone', 'fries'],
  },
  {
    slug: 'french_toast',
    label: 'French Toast',
    category: 'grain',
    keywords: ['french toast'],
  },
  {
    slug: 'banana_bread',
    label: 'Banana Bread / Loaf',
    category: 'grain',
    keywords: ['banana bread', 'zucchini bread', 'pumpkin bread', 'pound cake'],
  },
  {
    slug: 'pasta',
    label: 'Pasta',
    category: 'grain',
    keywords: ['pasta', 'penne', 'macaroni', 'rigatoni', 'fusilli', 'farfalle', 'rotini', 'fettuccine', 'linguine', 'ravioli', 'tortellini', 'gnocchi', 'orzo', 'banza'],
    exclude: ['sauce', 'salad'],
  },
  {
    slug: 'spaghetti',
    label: 'Spaghetti',
    category: 'grain',
    keywords: ['spaghetti', 'angel hair', 'bolognese'],
    exclude: ['squash'],
  },
  {
    slug: 'pasta_dish',
    label: 'Mac & Cheese / Pasta Dish',
    category: 'grain',
    keywords: ['mac and cheese', 'mac & cheese', 'macaroni and cheese', 'alfredo', 'carbonara', 'pasta dish', 'pasta salad'],
  },
  {
    slug: 'lasagna',
    label: 'Lasagna',
    category: 'grain',
    keywords: ['lasagna', 'lasagne', 'baked ziti'],
  },
  {
    slug: 'noodles',
    label: 'Noodles',
    category: 'grain',
    keywords: ['noodle', 'noodles', 'udon', 'soba', 'lo mein', 'chow mein', 'rice noodles', 'egg noodles'],
    exclude: ['soup', 'ramen'],
  },
  {
    slug: 'ramen',
    label: 'Ramen / Pho',
    category: 'grain',
    keywords: ['ramen', 'pho', 'noodle soup'],
  },
  {
    slug: 'pad_thai',
    label: 'Pad Thai / Stir Fry',
    category: 'grain',
    keywords: ['pad thai', 'stir fry', 'stir-fry'],
  },
  {
    slug: 'flour',
    label: 'Flour / Baking Mix',
    category: 'grain',
    keywords: ['flour', 'all purpose flour', 'almond flour', 'coconut flour', 'wheat flour', 'baking mix', 'cornmeal', 'cornstarch'],
    exclude: ['tortilla', 'tortillas'],
  },

  /* ================================================================= DRINKS */
  {
    slug: 'coffee',
    label: 'Coffee',
    category: 'drink',
    keywords: ['coffee', 'espresso', 'latte', 'cappuccino', 'americano', 'cold brew', 'iced coffee', 'mocha', 'macchiato', 'frappuccino'],
    exclude: ['cake', 'creamer', 'ice cream', 'candy'],
  },
  {
    slug: 'tea',
    label: 'Tea',
    category: 'drink',
    keywords: ['tea', 'green tea', 'black tea', 'herbal tea', 'chai', 'matcha', 'iced tea', 'sweet tea', 'kombucha'],
    exclude: ['bubble tea', 'boba'],
  },
  {
    slug: 'teapot',
    label: 'Brewed Tea',
    category: 'drink',
    keywords: ['oolong', 'chamomile', 'earl grey'],
  },
  {
    slug: 'mate',
    label: 'Yerba Mate',
    category: 'drink',
    keywords: ['yerba mate', 'mate'],
    exclude: ['coffee mate'],
  },
  {
    slug: 'bubble_tea',
    label: 'Boba / Bubble Tea',
    category: 'drink',
    keywords: ['bubble tea', 'boba', 'milk tea'],
  },
  {
    slug: 'water',
    label: 'Water / Seltzer',
    category: 'drink',
    keywords: ['water', 'sparkling water', 'seltzer', 'la croix', 'bubly', 'topo chico', 'mineral water', 'electrolyte', 'liquid iv', 'gatorade', 'powerade', 'bodyarmor'],
    exclude: ['watermelon', 'watercress', 'chestnut'],
  },
  {
    slug: 'soda',
    label: 'Soda / Energy Drink',
    category: 'drink',
    keywords: ['soda', 'cola', 'coke', 'coca-cola', 'diet coke', 'coke zero', 'pepsi', 'sprite', 'dr pepper', 'mountain dew', 'root beer', 'ginger ale', 'energy drink', 'red bull', 'monster', 'celsius', 'alani', 'ghost energy', 'olipop', 'poppi'],
    exclude: ['baking soda', 'club soda', 'ice cream'],
  },
  {
    slug: 'soda_cup',
    label: 'Fountain Drink / Shake',
    category: 'drink',
    keywords: ['fountain drink', 'milkshake', 'frosty', 'mcflurry', 'slushie', 'iced drink'],
  },
  {
    slug: 'juice',
    label: 'Juice / Lemonade',
    category: 'drink',
    keywords: ['juice', 'orange juice', 'apple juice', 'cranberry juice', 'grape juice', 'lemonade', 'limeade', 'apple cider'],
    exclude: ['vinegar'],
  },
  {
    slug: 'juice_box',
    label: 'Juice Box',
    category: 'drink',
    keywords: ['juice box', 'capri sun', 'honest kids'],
  },
  {
    slug: 'smoothie',
    label: 'Smoothie',
    category: 'drink',
    keywords: ['smoothie', 'acai bowl', 'açaí'],
  },
  {
    slug: 'beer',
    label: 'Beer',
    category: 'drink',
    keywords: ['beer', 'ipa', 'lager', 'pilsner', 'stout', 'ale', 'michelob', 'bud light', 'miller lite', 'coors', 'corona', 'heineken', 'hard seltzer', 'white claw', 'truly'],
    exclude: ['root beer', 'ginger beer', 'battered'],
  },
  {
    slug: 'wine',
    label: 'Wine',
    category: 'drink',
    keywords: ['wine', 'red wine', 'white wine', 'rosé', 'rose wine', 'pinot', 'cabernet', 'chardonnay', 'merlot', 'sauvignon'],
    exclude: ['vinegar', 'cooking wine'],
  },
  {
    slug: 'champagne',
    label: 'Champagne / Prosecco',
    category: 'drink',
    keywords: ['champagne', 'prosecco', 'sparkling wine', 'mimosa'],
  },
  {
    slug: 'cocktail',
    label: 'Cocktail',
    category: 'drink',
    keywords: ['cocktail', 'martini', 'margarita', 'mojito', 'cosmopolitan', 'daiquiri', 'aperol'],
  },
  {
    slug: 'tropical_drink',
    label: 'Tropical Drink',
    category: 'drink',
    keywords: ['pina colada', 'piña colada', 'mai tai', 'punch', 'tiki'],
  },
  {
    slug: 'whiskey',
    label: 'Spirits / Whiskey',
    category: 'drink',
    keywords: ['whiskey', 'whisky', 'bourbon', 'scotch', 'vodka', 'gin', 'rum', 'tequila', 'mezcal', 'brandy', 'cognac', 'old fashioned', 'liquor'],
  },
  {
    slug: 'sake',
    label: 'Sake / Soju',
    category: 'drink',
    keywords: ['sake', 'soju'],
  },
  {
    slug: 'ice_cube',
    label: 'Ice',
    category: 'drink',
    keywords: ['ice cube', 'ice cubes'],
  },

  /* ========================================================= MEALS & SNACKS */
  {
    slug: 'burger',
    label: 'Burger',
    category: 'snack',
    keywords: ['burger', 'cheeseburger', 'hamburger', 'big mac', 'whopper', 'quarter pounder', 'double-double', 'slider', 'sliders', 'veggie burger', 'turkey burger'],
    exclude: ['burrito', 'sandwich', 'patty', 'hamburger helper'],
  },
  {
    slug: 'sandwich',
    label: 'Sandwich / Sub',
    category: 'snack',
    keywords: ['sandwich', 'chick-fil-a', 'chicken sandwich', 'club sandwich', 'grilled cheese', 'blt', 'panini', 'sub', 'hoagie', 'reuben', 'philly cheesesteak', 'cheesesteak', 'pb&j', 'po boy', 'cubano', 'melts', 'mcchicken', 'mcmuffin', 'mcgriddle'],
    exclude: ['burger', 'burrito', 'ice cream sandwich'],
  },
  {
    slug: 'fries',
    label: 'French Fries',
    category: 'snack',
    keywords: ['french fries', 'fries', 'waffle fries', 'curly fries', 'sweet potato fries', 'tater tots', 'tots'],
  },
  {
    slug: 'pizza',
    label: 'Pizza',
    category: 'snack',
    keywords: ['pizza', 'pepperoni pizza', 'cheese pizza', 'calzone', 'stromboli'],
    exclude: ['sauce', 'crust', 'dough', 'rolls'],
  },
  {
    slug: 'hot_dog',
    label: 'Hot Dog',
    category: 'snack',
    keywords: ['hot dog', 'hotdog', 'corn dog', 'frankfurter', 'wiener'],
  },
  {
    slug: 'taco',
    label: 'Taco',
    category: 'snack',
    keywords: ['taco', 'tacos', 'gordita', 'chalupa', 'crunchwrap', 'quesadilla', 'nachos'],
    exclude: ['seasoning', 'sauce', 'shell', 'salad', 'burrito'],
  },
  {
    slug: 'burrito',
    label: 'Burrito',
    category: 'snack',
    keywords: ['burrito', 'burritos', 'breakfast burrito', 'chimichanga'],
    exclude: ['bowl', 'burger', 'sandwich'],
  },
  {
    slug: 'enchilada',
    label: 'Enchilada',
    category: 'snack',
    keywords: ['enchilada', 'enchiladas', 'chilaquiles'],
  },
  {
    slug: 'tamale',
    label: 'Tamale',
    category: 'snack',
    keywords: ['tamale', 'tamales'],
  },
  {
    slug: 'pita_wrap',
    label: 'Gyro / Stuffed Wrap',
    category: 'snack',
    keywords: ['shawarma', 'doner', 'kebab', 'falafel wrap', 'stuffed pita'],
  },
  {
    slug: 'falafel',
    label: 'Falafel',
    category: 'snack',
    keywords: ['falafel'],
  },
  {
    slug: 'sushi',
    label: 'Sushi',
    category: 'snack',
    keywords: ['sushi', 'sashimi', 'nigiri', 'california roll', 'spicy tuna roll', 'maki'],
  },
  {
    slug: 'dumpling',
    label: 'Dumplings / Gyoza',
    category: 'snack',
    keywords: ['dumpling', 'dumplings', 'gyoza', 'potsticker', 'potstickers', 'wonton', 'dim sum', 'pierogi', 'empanada'],
  },
  {
    slug: 'curry',
    label: 'Curry',
    category: 'snack',
    keywords: ['curry', 'tikka masala', 'butter chicken', 'korma', 'vindaloo', 'dal', 'biryani'],
    exclude: ['powder'],
  },
  {
    slug: 'soup',
    label: 'Soup / Chili',
    category: 'snack',
    keywords: ['soup', 'chili', 'chowder', 'bisque', 'broth', 'bone broth', 'minestrone', 'gazpacho', 'gumbo'],
    exclude: ['ramen', 'pho'],
  },
  {
    slug: 'stew',
    label: 'Stew / Casserole',
    category: 'snack',
    keywords: ['stew', 'casserole', 'pot pie', 'goulash', 'stroganoff', 'shepherd\'s pie'],
  },
  {
    slug: 'paella',
    label: 'Paella / Skillet',
    category: 'snack',
    keywords: ['paella', 'jambalaya', 'shakshuka', 'skillet'],
  },
  {
    slug: 'bento',
    label: 'Bento / Meal Box',
    category: 'snack',
    keywords: ['bento', 'meal prep', 'lunchbox', 'lunchable', 'combo meal'],
  },
  {
    slug: 'takeout',
    label: 'Takeout / Asian Box',
    category: 'snack',
    keywords: ['orange chicken', 'general tso', 'kung pao', 'beef and broccoli', 'teriyaki chicken', 'egg roll', 'spring roll', 'crab rangoon', 'panda express'],
  },
  {
    slug: 'canned_food',
    label: 'Canned Food',
    category: 'snack',
    keywords: ['canned', 'spam', 'chef boyardee', 'spaghettios'],
    exclude: ['tuna', 'chicken', 'salmon', 'sardine', 'beans', 'corn', 'tomato', 'soup', 'pineapple', 'peach'],
  },
  {
    slug: 'fondue',
    label: 'Fondue / Dip',
    category: 'snack',
    keywords: ['fondue', 'spinach dip', 'artichoke dip', 'french onion dip', 'buffalo chicken dip'],
  },
  {
    slug: 'oden',
    label: 'Skewer / Satay',
    category: 'snack',
    keywords: ['skewer', 'skewers', 'satay', 'yakitori', 'oden', 'kabob'],
  },
  {
    slug: 'fish_cake',
    label: 'Fish Cake / Narutomaki',
    category: 'snack',
    keywords: ['fish cake', 'narutomaki', 'kamaboko'],
  },
  {
    slug: 'popcorn',
    label: 'Popcorn / Chips',
    category: 'snack',
    keywords: ['popcorn', 'skinny pop', 'smartfood', 'potato chips', 'tortilla chips', 'doritos', 'lays', 'pringles', 'cheetos', 'fritos', 'kettle chips', 'quest chips', 'chips'],
    exclude: ['chocolate chips', 'pickle chips'],
  },
  {
    slug: 'pretzel',
    label: 'Pretzel',
    category: 'snack',
    keywords: ['pretzel', 'pretzels'],
  },
  {
    slug: 'almonds',
    label: 'Almonds / Nuts',
    category: 'snack',
    keywords: ['almond', 'almonds', 'cashew', 'cashews', 'pistachio', 'pistachios', 'pecan', 'pecans', 'macadamia', 'hazelnut', 'hazelnuts', 'mixed nuts', 'trail mix', 'chia', 'chia seeds', 'flax', 'flaxseed', 'pumpkin seeds', 'pepitas', 'sunflower seeds', 'hemp hearts', 'nuts'],
    exclude: ['milk', 'butter', 'flour', 'oil', 'extract', 'coconut', 'donut', 'doughnut'],
  },
  {
    slug: 'walnut',
    label: 'Walnuts',
    category: 'snack',
    keywords: ['walnut', 'walnuts'],
  },
  {
    slug: 'peanuts',
    label: 'Peanuts',
    category: 'snack',
    keywords: ['peanut', 'peanuts', 'roasted peanuts'],
    exclude: ['butter', 'peanut butter', 'oil', 'sauce', 'reese', 'm&m', 'snickers'],
  },
  {
    slug: 'chestnut',
    label: 'Chestnuts',
    category: 'snack',
    keywords: ['chestnut', 'chestnuts'],
  },
  {
    slug: 'dark_chocolate',
    label: 'Chocolate',
    category: 'snack',
    keywords: ['chocolate', 'dark chocolate', 'milk chocolate', 'chocolate bar', 'chocolate chips', 'cocoa', 'cacao', 'snickers', 'reese', 'kit kat', 'm&m', 'hershey', 'ghirardelli', 'lindt', 'twix'],
    exclude: ['milk', 'cake', 'cookie', 'cookies', 'brownie', 'ice cream', 'protein', 'shake', 'donut', 'muffin', 'syrup'],
  },
  {
    slug: 'cookie',
    label: 'Cookie',
    category: 'snack',
    keywords: ['cookie', 'cookies', 'oreo', 'oreos', 'biscotti', 'macaron', 'macarons', 'wafer', 'graham cracker', 'fig newton'],
    exclude: ['butter', 'dough ice cream', 'fortune cookie'],
  },
  {
    slug: 'fortune_cookie',
    label: 'Fortune Cookie',
    category: 'snack',
    keywords: ['fortune cookie'],
  },
  {
    slug: 'brownie',
    label: 'Brownie',
    category: 'snack',
    keywords: ['brownie', 'brownies', 'blondie', 'fudge'],
  },
  {
    slug: 'donut',
    label: 'Donut',
    category: 'snack',
    keywords: ['donut', 'donuts', 'doughnut', 'doughnuts', 'churro', 'churros', 'beignet', 'cinnamon roll', 'danish', 'scone'],
  },
  {
    slug: 'cupcake',
    label: 'Cupcake / Muffin',
    category: 'snack',
    keywords: ['cupcake', 'cupcakes', 'muffin', 'muffins'],
    exclude: ['english muffin', 'mcmuffin'],
  },
  {
    slug: 'cake',
    label: 'Cake',
    category: 'snack',
    keywords: ['cake', 'shortcake', 'tiramisu', 'sponge cake', 'angel food cake', 'coffee cake', 'carrot cake'],
    exclude: ['pancake', 'cheesecake', 'chocolate cake', 'cupcake', 'rice cake', 'fish cake', 'crab cake', 'birthday cake', 'moon cake'],
  },
  {
    slug: 'chocolate_cake',
    label: 'Chocolate Cake',
    category: 'snack',
    keywords: ['chocolate cake', 'lava cake', 'devil\'s food'],
  },
  {
    slug: 'birthday_cake',
    label: 'Birthday Cake',
    category: 'snack',
    keywords: ['birthday cake', 'funfetti'],
  },
  {
    slug: 'cheesecake',
    label: 'Cheesecake',
    category: 'snack',
    keywords: ['cheesecake'],
  },
  {
    slug: 'pie',
    label: 'Pie / Tart',
    category: 'snack',
    keywords: ['pie', 'apple pie', 'pumpkin pie', 'pecan pie', 'cherry pie', 'tart', 'cobbler', 'crisp', 'strudel'],
    exclude: ['pot pie', 'pizza', 'shepherd'],
  },
  {
    slug: 'ice_cream',
    label: 'Ice Cream',
    category: 'snack',
    keywords: ['ice cream', 'gelato', 'frozen yogurt', 'froyo', 'halo top', 'ninja creami', 'sorbet', 'sherbet', 'popsicle', 'sundae'],
  },
  {
    slug: 'soft_serve',
    label: 'Soft Serve',
    category: 'snack',
    keywords: ['soft serve', 'ice cream cone', 'blizzard'],
  },
  {
    slug: 'shaved_ice',
    label: 'Shaved Ice / Snow Cone',
    category: 'snack',
    keywords: ['shaved ice', 'snow cone', 'italian ice'],
  },
  {
    slug: 'custard',
    label: 'Pudding / Custard',
    category: 'snack',
    keywords: ['pudding', 'custard', 'flan', 'mousse', 'jello', 'jell-o', 'gelatin', 'panna cotta', 'creme brulee'],
  },
  {
    slug: 'candy',
    label: 'Candy / Gummies',
    category: 'snack',
    keywords: ['candy', 'gummy', 'gummies', 'gummy bears', 'skittles', 'starburst', 'sour patch', 'licorice', 'caramel', 'marshmallow', 'marshmallows', 'taffy', 'mint'],
    exclude: ['cotton candy grapes', 'yams'],
  },
  {
    slug: 'lollipop',
    label: 'Lollipop',
    category: 'snack',
    keywords: ['lollipop', 'sucker', 'dum dum'],
  },
  {
    slug: 'moon_cake',
    label: 'Mooncake / Pastry',
    category: 'snack',
    keywords: ['mooncake', 'moon cake', 'baklava', 'cannoli', 'eclair'],
  },
  {
    slug: 'dango',
    label: 'Mochi / Dango',
    category: 'snack',
    keywords: ['mochi', 'dango'],
  },

  /* ====================================================== CONDIMENTS & OILS */
  {
    slug: 'olive_oil',
    label: 'Olive Oil / Cooking Oil',
    category: 'condiment',
    keywords: ['olive oil', 'avocado oil', 'coconut oil', 'canola oil', 'vegetable oil', 'sesame oil', 'cooking spray', 'pam', 'oil'],
    exclude: ['fish oil', 'tuna in oil', 'sardines in oil'],
  },
  {
    slug: 'dressing',
    label: 'Salad Dressing',
    category: 'condiment',
    keywords: ['dressing', 'ranch', 'ranch dressing', 'caesar dressing', 'vinaigrette', 'italian dressing', 'blue cheese dressing', 'thousand island', 'honey mustard', 'balsamic glaze', 'bolthouse'],
  },
  {
    slug: 'mayonnaise',
    label: 'Mayonnaise / Aioli',
    category: 'condiment',
    keywords: ['mayonnaise', 'mayo', 'aioli', 'miracle whip', 'hellmann', 'dukes mayo', 'kewpie'],
  },
  {
    slug: 'ketchup',
    label: 'Ketchup',
    category: 'condiment',
    keywords: ['ketchup', 'catsup', 'tomato paste', 'marinara', 'pasta sauce', 'pizza sauce', 'tomato sauce'],
  },
  {
    slug: 'mustard',
    label: 'Mustard',
    category: 'condiment',
    keywords: ['mustard', 'dijon', 'yellow mustard', 'spicy brown mustard'],
    exclude: ['greens', 'honey mustard'],
  },
  {
    slug: 'hot_sauce',
    label: 'Hot Sauce / BBQ',
    category: 'condiment',
    keywords: ['hot sauce', 'sriracha', 'tabasco', 'frank\'s redhot', 'cholula', 'buffalo sauce', 'bbq sauce', 'barbecue sauce', 'chili crisp', 'gochujang', 'harissa'],
  },
  {
    slug: 'salsa',
    label: 'Salsa / Pico',
    category: 'condiment',
    keywords: ['salsa', 'pico de gallo', 'salsa verde', 'enchilada sauce', 'taco sauce'],
  },
  {
    slug: 'guacamole',
    label: 'Guacamole',
    category: 'condiment',
    keywords: ['guacamole', 'guac'],
  },
  {
    slug: 'hummus',
    label: 'Hummus',
    category: 'condiment',
    keywords: ['hummus', 'baba ganoush', 'tzatziki', 'tahini'],
    aliases: ['sabra hummus', 'cedar\'s hummus', 'roasted red pepper hummus'],
  },
  {
    slug: 'soy_sauce',
    label: 'Soy Sauce / Teriyaki',
    category: 'condiment',
    keywords: ['soy sauce', 'tamari', 'coconut aminos', 'liquid aminos', 'teriyaki sauce', 'worcestershire', 'oyster sauce', 'hoisin', 'fish sauce'],
  },
  {
    slug: 'vinegar',
    label: 'Vinegar',
    category: 'condiment',
    keywords: ['vinegar', 'apple cider vinegar', 'balsamic vinegar', 'red wine vinegar', 'rice vinegar', 'white vinegar'],
  },
  {
    slug: 'peanut_butter',
    label: 'Peanut / Nut Butter',
    category: 'condiment',
    keywords: ['peanut butter', 'almond butter', 'cashew butter', 'sunflower butter', 'sunbutter', 'pb2', 'pbfit', 'nutella', 'nut butter', 'cookie butter', 'biscoff'],
  },
  {
    slug: 'honey',
    label: 'Honey',
    category: 'condiment',
    keywords: ['honey', 'raw honey', 'manuka honey', 'hot honey'],
    exclude: ['honeydew', 'honeycrisp', 'mustard', 'ham', 'turkey', 'oats', 'cereal', 'bun', 'nut'],
  },
  {
    slug: 'syrup',
    label: 'Syrup / Maple Syrup',
    category: 'condiment',
    keywords: ['maple syrup', 'syrup', 'pancake syrup', 'sugar free syrup', 'agave', 'molasses', 'chocolate syrup', 'caramel syrup', 'cary\'s'],
    aliases: ['log cabin', 'aunt jemima', 'pearl milling', 'walden farms'],
  },
  {
    slug: 'jam',
    label: 'Jam / Jelly / Preserves',
    category: 'condiment',
    keywords: ['jam', 'jelly', 'preserves', 'marmalade', 'fruit spread', 'apple butter', 'cranberry sauce'],
    exclude: ['jelly bean', 'jelly beans'],
  },
  {
    slug: 'sugar',
    label: 'Sugar / Sweetener',
    category: 'condiment',
    keywords: ['sugar', 'allulose', 'stevia', 'erythritol', 'monk fruit', 'splenda', 'swerve', 'truvia', 'brown sugar', 'powdered sugar', 'sweetener', 'xylitol'],
    exclude: ['snap peas', 'sugar cookie', 'sugar free', 'no sugar'],
  },
  {
    slug: 'salt',
    label: 'Salt / Seasoning',
    category: 'condiment',
    keywords: ['salt', 'sea salt', 'seasoning', 'spice', 'everything bagel seasoning', 'taco seasoning', 'black pepper', 'cinnamon', 'paprika', 'cumin', 'turmeric', 'nutritional yeast'],
    exclude: ['salted', 'unsalted', 'saltine', 'saltines'],
  },
];

export const CURATED_GENERIC_ICONS: readonly CuratedGenericIcon[] = RAW_ICONS.map((item) => ({
  ...item,
  dataUrl: `/icons/food/${item.slug}.svg`,
}));

const BY_SLUG = new Map(CURATED_GENERIC_ICONS.map((icon) => [icon.slug, icon]));

/**
 * Legacy slug mapping so any pre-Phase-15 `generic:<slug>` override keeps
 * resolving cleanly forever.
 */
const LEGACY_SLUG_MAP: Record<string, string> = {
  // All 36 Phase 14 slugs exist directly in RAW_ICONS; map common aliases too.
  melon: 'cantaloupe',
  tangerine: 'clementine',
  mandarin: 'clementine',
  citrus: 'orange',
  chicken: 'chicken_breast',
  pancake: 'pancakes',
  mayo: 'mayonnaise',
  maple_syrup: 'syrup',
  cherries: 'cherry',
  blueberries: 'blueberry',
  strawberries: 'strawberry',
  raspberries: 'raspberry',
  blackberries: 'blackberry',
  red_grapes: 'grapes',
};

export function getCuratedGenericIcon(slug: string): CuratedGenericIcon | null {
  const direct = BY_SLUG.get(slug);
  if (direct) return direct;
  const mapped = LEGACY_SLUG_MAP[slug];
  return mapped ? (BY_SLUG.get(mapped) ?? null) : null;
}

/** ASCII a-z / 0-9; false past either end of the string. */
function isWordCharAt(s: string, i: number): boolean {
  const c = s.charCodeAt(i);
  return (c >= 97 && c <= 122) || (c >= 48 && c <= 57);
}

/**
 * Whole-word containment on lowercase text. Plain string search rather than a
 * RegExp per term: this runs thousands of times per food row, and compiling
 * the patterns was most of the cost of drawing Today and Add.
 */
function hasWord(hay: string, term: string): boolean {
  for (let i = hay.indexOf(term); i !== -1; i = hay.indexOf(term, i + 1)) {
    if (!isWordCharAt(hay, i - 1) && !isWordCharAt(hay, i + term.length)) return true;
  }
  return false;
}

/**
 * Search curated generic icons for the browse/search picker.
 * Matches label, slug, keywords, aliases (e.g. Honeycrisp -> Apple, Hass -> Avocado,
 * seedless -> Watermelon), and category label.
 */
export function searchCuratedGenericIcons(query: string): readonly CuratedGenericIcon[] {
  const q = query.trim().toLowerCase();
  if (!q) return CURATED_GENERIC_ICONS;
  const tokens = q.split(/\s+/).filter(Boolean);
  return CURATED_GENERIC_ICONS.filter((icon) => {
    const hay = [
      icon.label,
      icon.slug.replace(/_/g, ' '),
      GENERIC_ICON_CATEGORY_LABELS[icon.category],
      ...icon.keywords,
      ...(icon.aliases ?? []),
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

/**
 * Match a food to a curated generic icon by name/brand/category keywords.
 *
 * Phase 15 tightening:
 *  - Strict word boundaries and specificity order (longer multi-word phrases first).
 *  - Name matches strongly outrank brand/category matches.
 *  - False-friend exclusions prevent wrong icons (e.g. strawberry yogurt -> yogurt,
 *    breaded chicken -> chicken, hummus != beans, burger != burrito/sandwich,
 *    apple cider vinegar -> vinegar).
 *  - When unsure, returns null so the light-tile category glyph is shown instead of a wrong icon.
 */
export function matchCuratedGenericIcon(
  name: string,
  brand?: string | null,
  attributes?: FoodAttributes | null,
): CuratedGenericIcon | null {
  const key = JSON.stringify([name, brand ?? '', attributes?.categories ?? []]);
  const cached = matchCache.get(key);
  if (cached !== undefined) return cached;
  const match = findCuratedGenericIcon(name, brand, attributes);
  if (matchCache.size >= MATCH_CACHE_MAX) matchCache.clear();
  matchCache.set(key, match);
  return match;
}

/** The match depends only on these inputs, so rows redrawn on every keystroke reuse it. */
const matchCache = new Map<string, CuratedGenericIcon | null>();
const MATCH_CACHE_MAX = 2000;

function findCuratedGenericIcon(
  name: string,
  brand?: string | null,
  attributes?: FoodAttributes | null,
): CuratedGenericIcon | null {
  const nameLower = name.toLowerCase();
  const fullHay = `${nameLower} ${(brand ?? '').toLowerCase()}`.trim();
  const catHay = (attributes?.categories ?? []).join(' ').toLowerCase();

  let best: { icon: CuratedGenericIcon; score: number } | null = null;

  for (const icon of CURATED_GENERIC_ICONS) {
    // Disqualify if any false-friend exclusion term appears in the food name/brand.
    if (icon.exclude && icon.exclude.some((ex) => hasWord(fullHay, ex))) {
      continue;
    }

    for (const kw of icon.keywords) {
      let score = 0;
      if (hasWord(nameLower, kw)) {
        // Direct match in food name: base 1000 + keyword length * 10 + word count bonus
        const words = kw.split(/\s+/).length;
        score = 1000 + kw.length * 10 + (words > 1 ? 80 : 0);
        // Exact full-name match bonus
        if (nameLower.trim() === kw) score += 200;
      } else if (brand && hasWord(fullHay, kw)) {
        score = 500 + kw.length * 10;
      } else if (catHay && hasWord(catHay, kw)) {
        // Category-only match only when no exclusion is triggered in categories either
        if (icon.exclude && icon.exclude.some((ex) => hasWord(catHay, ex))) continue;
        score = 100 + kw.length * 10;
      }

      if (score > 0 && (!best || score > best.score)) {
        best = { icon, score };
      }
    }
  }

  return best?.icon ?? null;
}

/** True when a food appears to be a generic/unbranded staple rather than a packaged brand product. */
export function isGenericFood(name: string, brand?: string | null): boolean {
  const b = (brand ?? '').trim().toLowerCase();
  if (!b || b === 'generic' || b === 'usda' || b === 'none') return true;
  if (/\b(raw|fresh)\b/i.test(name)) return true;
  return false;
}
