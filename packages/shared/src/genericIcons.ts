import type { FoodAttributes } from './attributes.ts';

export interface CuratedGenericIcon {
  slug: string;
  label: string;
  keywords: readonly string[];
  /** Clean full-color SVG data URI rendered on a light tile. */
  dataUrl: string;
}

function svgDataUrl(inner: string, bg = '#FAF8F5'): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<rect width="64" height="64" rx="12" fill="${bg}"/>` +
    inner +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * Curated generic food icons (Phase 14 WS4): clean stock-style vector art for
 * foods Nick actually logs plus obvious generics. Shipped in repo, zero CDN,
 * instant VeSync-style recognition on light/off-white tiles.
 */
export const CURATED_GENERIC_ICONS: readonly CuratedGenericIcon[] = [
  {
    slug: 'banana',
    label: 'Banana',
    keywords: ['banana', 'bananas'],
    dataUrl: svgDataUrl(
      '<path d="M16 44c12 4 28-4 33-21 1-3 0-6-2-7-1 1-2 4-4 8-5 10-16 15-26 14-3 0-4 4-1 6z" fill="#F4C430" stroke="#C99614" stroke-width="2" stroke-linejoin="round"/>' +
        '<path d="M47 16l3-3" stroke="#7A5220" stroke-width="3" stroke-linecap="round"/>' +
        '<path d="M22 41c9 1 19-4 23-14" fill="none" stroke="#FFE680" stroke-width="2.5" stroke-linecap="round"/>',
    ),
  },
  {
    slug: 'apple',
    label: 'Apple',
    keywords: ['apple', 'apples', 'honeycrisp', 'gala', 'fuji', 'granny smith'],
    dataUrl: svgDataUrl(
      '<path d="M32 20c-8-4-17 3-16 14 1 11 7 18 13 18 2 0 3-1 3-1s1 1 3 1c6 0 12-7 13-18 1-11-8-18-16-14z" fill="#E0483E" stroke="#B02C24" stroke-width="2"/>' +
        '<path d="M32 20c0-5 2-8 5-10" fill="none" stroke="#6E4424" stroke-width="2.5" stroke-linecap="round"/>' +
        '<path d="M34 14c4-4 9-3 10 1-4 3-8 2-10-1z" fill="#52A447"/>' +
        '<ellipse cx="25" cy="30" rx="3" ry="6" fill="#FF8A80" opacity="0.45" transform="rotate(-15 25 30)"/>',
    ),
  },
  {
    slug: 'berries',
    label: 'Berries',
    keywords: ['blueberry', 'blueberries', 'strawberry', 'strawberries', 'raspberry', 'raspberries', 'blackberry', 'blackberries', 'berry', 'berries'],
    dataUrl: svgDataUrl(
      '<circle cx="24" cy="36" r="11" fill="#4B5EAA" stroke="#2F3D78" stroke-width="2"/>' +
        '<circle cx="40" cy="38" r="10" fill="#D93B58" stroke="#A6223B" stroke-width="2"/>' +
        '<circle cx="32" cy="24" r="10" fill="#5E72C4" stroke="#36468A" stroke-width="2"/>' +
        '<circle cx="29" cy="21" r="2.5" fill="#9EB0F5" opacity="0.6"/>' +
        '<circle cx="21" cy="33" r="2.5" fill="#8C9EE8" opacity="0.5"/>',
    ),
  },
  {
    slug: 'orange',
    label: 'Orange / Citrus',
    keywords: ['orange', 'oranges', 'clementine', 'mandarin', 'tangerine', 'grapefruit', 'lemon', 'lime'],
    dataUrl: svgDataUrl(
      '<circle cx="32" cy="34" r="17" fill="#F58C26" stroke="#C76710" stroke-width="2"/>' +
        '<path d="M32 17c1-3 3-5 5-6" stroke="#6E4424" stroke-width="2.5" stroke-linecap="round"/>' +
        '<path d="M34 15c4-3 9-2 10 2-4 2-8 1-10-2z" fill="#52A447"/>' +
        '<circle cx="25" cy="28" r="3.5" fill="#FFB866" opacity="0.5"/>',
    ),
  },
  {
    slug: 'grapes',
    label: 'Grapes',
    keywords: ['grape', 'grapes'],
    dataUrl: svgDataUrl(
      '<path d="M32 12v8" stroke="#6E4424" stroke-width="2.5" stroke-linecap="round"/>' +
        '<circle cx="25" cy="26" r="6" fill="#7A49A5"/><circle cx="39" cy="26" r="6" fill="#7A49A5"/>' +
        '<circle cx="32" cy="27" r="6" fill="#8E5BC0"/><circle cx="22" cy="36" r="6" fill="#7A49A5"/>' +
        '<circle cx="32" cy="37" r="6" fill="#9A68CC"/><circle cx="42" cy="36" r="6" fill="#7A49A5"/>' +
        '<circle cx="27" cy="46" r="6" fill="#8E5BC0"/><circle cx="37" cy="46" r="6" fill="#7A49A5"/>' +
        '<circle cx="32" cy="52" r="5" fill="#8E5BC0"/>',
    ),
  },
  {
    slug: 'avocado',
    label: 'Avocado',
    keywords: ['avocado', 'guacamole'],
    dataUrl: svgDataUrl(
      '<path d="M32 11c-9 0-16 14-16 26 0 10 7 16 16 16s16-6 16-16c0-12-7-26-16-26z" fill="#467332" stroke="#2D4F1E" stroke-width="2"/>' +
        '<path d="M32 16c-6 0-11 11-11 21 0 7 5 11 11 11s11-4 11-11c0-10-5-21-11-21z" fill="#C4DC68"/>' +
        '<circle cx="32" cy="38" r="6.5" fill="#8C532B" stroke="#633719" stroke-width="1.5"/>',
    ),
  },
  {
    slug: 'egg',
    label: 'Egg',
    keywords: ['egg', 'eggs', 'egg white', 'egg whites', 'omelet', 'omelette', 'scrambled'],
    dataUrl: svgDataUrl(
      '<path d="M32 12c-10 0-17 15-17 26a17 17 0 0 0 34 0c0-11-7-26-17-26z" fill="#FFFDF7" stroke="#D8C9B0" stroke-width="2"/>' +
        '<circle cx="32" cy="38" r="9.5" fill="#F9B233" stroke="#E09412" stroke-width="1.5"/>' +
        '<circle cx="29" cy="35" r="2.5" fill="#FFE082" opacity="0.8"/>',
    ),
  },
  {
    slug: 'chicken_breast',
    label: 'Chicken',
    keywords: ['chicken', 'rotisserie', 'poultry', 'drumstick', 'thigh', 'tender', 'wing'],
    dataUrl: svgDataUrl(
      '<path d="M16 39c-2-9 6-20 18-22 10-2 17 4 15 13-2 10-13 17-24 16-5 0-8-3-9-7z" fill="#E39D64" stroke="#B66E36" stroke-width="2"/>' +
        '<path d="M23 30l7 7M30 25l8 8M38 22l6 6" stroke="#B66E36" stroke-width="2" stroke-linecap="round" opacity="0.65"/>' +
        '<ellipse cx="26" cy="27" rx="5" ry="2.5" fill="#F5C99B" opacity="0.55" transform="rotate(-25 26 27)"/>',
    ),
  },
  {
    slug: 'turkey',
    label: 'Turkey',
    keywords: ['turkey'],
    dataUrl: svgDataUrl(
      '<path d="M16 40c-1-10 7-20 19-21 10-1 16 5 14 14-2 9-12 15-23 14-6 0-9-3-10-7z" fill="#D98A54" stroke="#A65E2E" stroke-width="2"/>' +
        '<path d="M24 31c6-3 13-3 18 0" stroke="#F4C299" stroke-width="2.5" stroke-linecap="round" opacity="0.6"/>',
    ),
  },
  {
    slug: 'steak',
    label: 'Steak / Beef',
    keywords: ['steak', 'ribeye', 'sirloin', 'filet', 'roast beef', 'brisket', 'beef'],
    dataUrl: svgDataUrl(
      '<path d="M13 35c0-11 10-19 23-19 10 0 16 6 16 14 0 10-9 18-22 18-10 0-17-5-17-13z" fill="#C4453C" stroke="#8C2822" stroke-width="2"/>' +
        '<path d="M20 33c5-5 15-6 23-2M24 40c6-2 13-2 18 1" fill="none" stroke="#F6D5C8" stroke-width="2.5" stroke-linecap="round"/>' +
        '<circle cx="38" cy="27" r="3.5" fill="#FFF7EB" stroke="#DFC8AD" stroke-width="1.5"/>',
    ),
  },
  {
    slug: 'ground_beef',
    label: 'Ground Meat / Patty',
    keywords: ['ground beef', 'ground turkey', 'ground chicken', 'hamburger patty', 'meatball', 'meatballs', 'patty'],
    dataUrl: svgDataUrl(
      '<ellipse cx="32" cy="36" rx="20" ry="12" fill="#8C4A32" stroke="#5E2D1C" stroke-width="2"/>' +
        '<ellipse cx="32" cy="31" rx="20" ry="10" fill="#A85B3E" stroke="#6E3622" stroke-width="2"/>' +
        '<path d="M21 29l6 5M30 27l6 6M39 28l5 4" stroke="#5E2D1C" stroke-width="2" stroke-linecap="round" opacity="0.7"/>',
    ),
  },
  {
    slug: 'pork',
    label: 'Pork / Ham',
    keywords: ['pork', 'ham', 'sausage', 'bacon', 'pepperoni', 'salami'],
    dataUrl: svgDataUrl(
      '<path d="M15 36c0-10 9-18 20-18 10 0 15 6 15 14 0 9-8 16-20 16-9 0-15-5-15-12z" fill="#E68A8A" stroke="#B85656" stroke-width="2"/>' +
        '<path d="M22 32c5-4 14-4 20 0" fill="none" stroke="#FCE2DF" stroke-width="3" stroke-linecap="round"/>',
    ),
  },
  {
    slug: 'tuna',
    label: 'Canned Fish / Tuna',
    keywords: ['tuna', 'sardine', 'sardines', 'mackerel', 'anchovy', 'canned fish', 'herring'],
    dataUrl: svgDataUrl(
      '<ellipse cx="32" cy="40" rx="20" ry="9" fill="#9BB0C1" stroke="#5F7588" stroke-width="2"/>' +
        '<rect x="12" y="26" width="40" height="14" fill="#B8CAD8" stroke="#5F7588" stroke-width="2"/>' +
        '<ellipse cx="32" cy="26" rx="20" ry="9" fill="#E9EFF4" stroke="#5F7588" stroke-width="2"/>' +
        '<ellipse cx="32" cy="26" rx="14" ry="5.5" fill="#F2B8A2" stroke="#D1886E" stroke-width="1.5"/>',
    ),
  },
  {
    slug: 'salmon',
    label: 'Salmon / Fish',
    keywords: ['salmon', 'cod', 'tilapia', 'halibut', 'trout', 'fish', 'mahi', 'shrimp', 'seafood', 'crab', 'lobster'],
    dataUrl: svgDataUrl(
      '<path d="M13 38c3-11 14-18 28-17 7 1 11 5 11 11 0 9-11 16-25 16-8 0-14-4-14-10z" fill="#F28563" stroke="#C25535" stroke-width="2"/>' +
        '<path d="M22 28c4 4 6 10 6 16M32 23c4 5 6 11 6 18M42 23c3 4 4 9 4 14" fill="none" stroke="#FFD6C4" stroke-width="2.2" stroke-linecap="round"/>',
    ),
  },
  {
    slug: 'cottage_cheese',
    label: 'Cottage Cheese / Bowl',
    keywords: ['cottage cheese', 'ricotta'],
    dataUrl: svgDataUrl(
      '<path d="M12 31h40c0 12-8 20-20 20s-20-8-20-20z" fill="#5D8AA8" stroke="#3C617A" stroke-width="2"/>' +
        '<ellipse cx="32" cy="31" rx="20" ry="7" fill="#FFFFFF" stroke="#CFD8DC" stroke-width="1.5"/>' +
        '<circle cx="25" cy="29" r="4" fill="#F5F3EE"/><circle cx="34" cy="28" r="4.5" fill="#FAF8F5"/>' +
        '<circle cx="40" cy="31" r="3.5" fill="#F0EDE6"/><circle cx="29" cy="32" r="3.5" fill="#FFFFFF"/>',
    ),
  },
  {
    slug: 'yogurt',
    label: 'Yogurt',
    keywords: ['yogurt', 'yoghurt', 'skyr', 'kefir', 'greek yogurt', 'oikos', 'chobani', 'fage'],
    dataUrl: svgDataUrl(
      '<path d="M17 24h30l-4 26H21l-4-26z" fill="#FFFFFF" stroke="#B0BEC5" stroke-width="2" stroke-linejoin="round"/>' +
        '<rect x="14" y="19" width="36" height="6" rx="3" fill="#4A90D9" stroke="#2F6BB0" stroke-width="1.5"/>' +
        '<path d="M20 34h24v8H20z" fill="#E3F2FD"/>' +
        '<circle cx="32" cy="38" r="3" fill="#4A90D9"/>',
    ),
  },
  {
    slug: 'milk',
    label: 'Milk',
    keywords: ['milk', 'fairlife', 'almond milk', 'oat milk', 'soy milk', 'cream', 'half and half'],
    dataUrl: svgDataUrl(
      '<path d="M23 12h18l4 10v28a3 3 0 0 1-3 3H22a3 3 0 0 1-3-3V22l4-10z" fill="#FFFFFF" stroke="#90A4AE" stroke-width="2" stroke-linejoin="round"/>' +
        '<rect x="19" y="28" width="26" height="14" fill="#5BA4E6" opacity="0.85"/>' +
        '<path d="M23 12h18v5H23z" fill="#5BA4E6"/>',
    ),
  },
  {
    slug: 'cheese',
    label: 'Cheese',
    keywords: ['cheese', 'cheddar', 'mozzarella', 'parmesan', 'swiss', 'provolone', 'feta', 'gouda', 'brie', 'cream cheese'],
    dataUrl: svgDataUrl(
      '<path d="M12 30l24-13 16 11v20H12V30z" fill="#F7C948" stroke="#C99614" stroke-width="2" stroke-linejoin="round"/>' +
        '<path d="M12 30h40" stroke="#C99614" stroke-width="1.5"/>' +
        '<circle cx="24" cy="39" r="3.5" fill="#E0A51E"/><circle cx="38" cy="42" r="2.8" fill="#E0A51E"/>' +
        '<circle cx="43" cy="35" r="2.2" fill="#E0A51E"/>',
    ),
  },
  {
    slug: 'butter',
    label: 'Butter',
    keywords: ['butter', 'ghee', 'margarine'],
    dataUrl: svgDataUrl(
      '<rect x="14" y="26" width="36" height="18" rx="4" fill="#FCE07A" stroke="#D1AA2A" stroke-width="2"/>' +
        '<path d="M14 44h36" stroke="#90A4AE" stroke-width="3" stroke-linecap="round"/>' +
        '<rect x="20" y="30" width="24" height="4" rx="2" fill="#FFF3B8" opacity="0.7"/>',
    ),
  },
  {
    slug: 'rice',
    label: 'Rice',
    keywords: ['rice', 'jasmine', 'basmati', 'brown rice', 'white rice', 'quinoa'],
    dataUrl: svgDataUrl(
      '<path d="M13 33h38c0 11-8 19-19 19s-19-8-19-19z" fill="#D95D39" stroke="#A13C1F" stroke-width="2"/>' +
        '<path d="M16 33c2-9 9-14 16-14s14 5 16 14H16z" fill="#FFFFFF" stroke="#CFD8DC" stroke-width="2"/>' +
        '<circle cx="26" cy="27" r="1.5" fill="#CFD8DC"/><circle cx="33" cy="24" r="1.5" fill="#CFD8DC"/><circle cx="39" cy="28" r="1.5" fill="#CFD8DC"/>',
    ),
  },
  {
    slug: 'oats',
    label: 'Oats / Cereal',
    keywords: ['oat', 'oats', 'oatmeal', 'granola', 'cereal', 'muesli', 'porridge'],
    dataUrl: svgDataUrl(
      '<path d="M13 33h38c0 11-8 19-19 19s-19-8-19-19z" fill="#6D7F91" stroke="#485766" stroke-width="2"/>' +
        '<path d="M16 33c2-8 9-12 16-12s14 4 16 12H16z" fill="#E8D2A6" stroke="#BFA06A" stroke-width="2"/>' +
        '<ellipse cx="26" cy="28" rx="3" ry="1.8" fill="#C9A870"/><ellipse cx="36" cy="27" rx="3" ry="1.8" fill="#C9A870"/>',
    ),
  },
  {
    slug: 'bread',
    label: 'Bread / Toast',
    keywords: ['bread', 'toast', 'bagel', 'english muffin', 'bun', 'roll', 'croissant', 'sourdough', 'brioche', 'muffin'],
    dataUrl: svgDataUrl(
      '<path d="M16 26c-4-2-4-11 4-13h24c8 2 8 11 4 13v22a3 3 0 0 1-3 3H19a3 3 0 0 1-3-3V26z" fill="#D49552" stroke="#9B6127" stroke-width="2"/>' +
        '<path d="M20 26c-2-2-2-7 3-9h18c5 2 5 7 3 9v21H20V26z" fill="#F7E4C1"/>',
    ),
  },
  {
    slug: 'tortilla',
    label: 'Tortilla / Wrap',
    keywords: ['tortilla', 'wrap', 'pita', 'flatbread', 'naan', 'taco'],
    dataUrl: svgDataUrl(
      '<circle cx="32" cy="32" r="20" fill="#F2D7A0" stroke="#C59F58" stroke-width="2"/>' +
        '<circle cx="24" cy="25" r="2.5" fill="#D4AC66" opacity="0.6"/>' +
        '<circle cx="39" cy="36" r="3" fill="#D4AC66" opacity="0.5"/>' +
        '<circle cx="29" cy="40" r="2" fill="#D4AC66" opacity="0.5"/>',
    ),
  },
  {
    slug: 'pasta',
    label: 'Pasta / Noodles',
    keywords: ['pasta', 'spaghetti', 'noodle', 'noodles', 'macaroni', 'penne', 'ramen', 'lasagna'],
    dataUrl: svgDataUrl(
      '<path d="M13 35h38c0 10-8 17-19 17s-19-7-19-17z" fill="#ECEFF1" stroke="#B0BEC5" stroke-width="2"/>' +
        '<path d="M17 34c4-10 26-10 30 0" fill="#F4C95D" stroke="#C99824" stroke-width="2"/>' +
        '<circle cx="32" cy="29" r="5" fill="#D9453A"/>',
    ),
  },
  {
    slug: 'potato',
    label: 'Potato',
    keywords: ['potato', 'potatoes', 'fries', 'french fries', 'hash brown', 'tater', 'mashed potato'],
    dataUrl: svgDataUrl(
      '<ellipse cx="32" cy="33" rx="20" ry="14" fill="#C99B66" stroke="#966A3A" stroke-width="2" transform="rotate(-12 32 33)"/>' +
        '<circle cx="24" cy="30" r="1.5" fill="#8C6032"/><circle cx="38" cy="35" r="1.5" fill="#8C6032"/><circle cx="33" cy="26" r="1.2" fill="#8C6032"/>',
    ),
  },
  {
    slug: 'sweet_potato',
    label: 'Sweet Potato',
    keywords: ['sweet potato', 'yam'],
    dataUrl: svgDataUrl(
      '<path d="M14 40c3-13 18-24 34-21 3 1 4 4 2 8-4 12-19 23-33 20-3-1-4-4-3-7z" fill="#D96B38" stroke="#9E4218" stroke-width="2"/>' +
        '<path d="M23 36c6-5 13-9 19-11" stroke="#F4A06C" stroke-width="2" stroke-linecap="round" opacity="0.65"/>',
    ),
  },
  {
    slug: 'broccoli',
    label: 'Broccoli / Veggies',
    keywords: ['broccoli', 'cauliflower', 'brussels', 'asparagus', 'green bean', 'green beans', 'zucchini', 'vegetable', 'veggies'],
    dataUrl: svgDataUrl(
      '<path d="M28 34h8l2 16h-12l2-16z" fill="#8AC265" stroke="#578B36" stroke-width="2" stroke-linejoin="round"/>' +
        '<circle cx="23" cy="28" r="9" fill="#4E9439" stroke="#326922" stroke-width="2"/>' +
        '<circle cx="41" cy="28" r="9" fill="#4E9439" stroke="#326922" stroke-width="2"/>' +
        '<circle cx="32" cy="21" r="10" fill="#5BA644" stroke="#326922" stroke-width="2"/>',
    ),
  },
  {
    slug: 'salad',
    label: 'Salad / Greens',
    keywords: ['salad', 'spinach', 'lettuce', 'kale', 'arugula', 'greens', 'coleslaw'],
    dataUrl: svgDataUrl(
      '<path d="M13 34h38c0 10-8 17-19 17s-19-7-19-17z" fill="#FFFFFF" stroke="#B0BEC5" stroke-width="2"/>' +
        '<circle cx="24" cy="28" r="8" fill="#5DB049"/><circle cx="39" cy="29" r="8" fill="#499838"/>' +
        '<circle cx="32" cy="25" r="8" fill="#73C45B"/><circle cx="36" cy="29" r="3" fill="#E0483E"/>',
    ),
  },
  {
    slug: 'tomato',
    label: 'Tomato / Salsa',
    keywords: ['tomato', 'tomatoes', 'salsa', 'marinara', 'ketchup', 'pepper', 'bell pepper', 'carrot', 'cucumber', 'onion'],
    dataUrl: svgDataUrl(
      '<circle cx="32" cy="35" r="16" fill="#E34A3B" stroke="#AD2D21" stroke-width="2"/>' +
        '<path d="M32 19l-5 4 5-1 5 1-5-4z" fill="#4E9439" stroke="#326922" stroke-width="1.5" stroke-linejoin="round"/>' +
        '<ellipse cx="25" cy="30" rx="3" ry="5" fill="#FF8A7A" opacity="0.45" transform="rotate(-20 25 30)"/>',
    ),
  },
  {
    slug: 'beans',
    label: 'Beans / Legumes',
    keywords: ['bean', 'beans', 'black bean', 'chickpea', 'lentil', 'hummus', 'edamame', 'peas', 'corn'],
    dataUrl: svgDataUrl(
      '<ellipse cx="24" cy="30" rx="9" ry="6" fill="#8C4834" stroke="#5E2D1E" stroke-width="2" transform="rotate(-25 24 30)"/>' +
        '<ellipse cx="40" cy="34" rx="9" ry="6" fill="#A65A42" stroke="#5E2D1E" stroke-width="2" transform="rotate(20 40 34)"/>' +
        '<ellipse cx="28" cy="43" rx="8" ry="5.5" fill="#7A3C2A" stroke="#5E2D1E" stroke-width="2" transform="rotate(10 28 43)"/>',
    ),
  },
  {
    slug: 'protein_shake',
    label: 'Protein Shake / Whey',
    keywords: ['whey', 'protein powder', 'protein shake', 'casein', 'isolate', 'smoothie', 'shake', 'premier protein', 'fairlife core'],
    dataUrl: svgDataUrl(
      '<path d="M20 20h24l-3 31H23l-3-31z" fill="#3C5A78" stroke="#243A50" stroke-width="2" stroke-linejoin="round"/>' +
        '<rect x="18" y="14" width="28" height="6" rx="2" fill="#243A50"/>' +
        '<rect x="27" y="10" width="10" height="4" rx="1.5" fill="#4A90D9"/>' +
        '<path d="M33 27l-5 9h4l-1 7 5-9h-4l1-7z" fill="#FFD54F"/>',
    ),
  },
  {
    slug: 'protein_bar',
    label: 'Protein Bar',
    keywords: ['protein bar', 'quest bar', 'built bar', 'granola bar', 'clif bar', 'kind bar', 'bar'],
    dataUrl: svgDataUrl(
      '<rect x="12" y="22" width="40" height="20" rx="5" fill="#6D4428" stroke="#472A16" stroke-width="2"/>' +
        '<path d="M18 28h28M18 35h22" stroke="#9C6B46" stroke-width="2.5" stroke-linecap="round"/>',
    ),
  },
  {
    slug: 'peanut_butter',
    label: 'Peanut Butter / Spread',
    keywords: ['peanut butter', 'almond butter', 'pb2', 'nutella', 'nut butter'],
    dataUrl: svgDataUrl(
      '<rect x="18" y="21" width="28" height="30" rx="6" fill="#C9873E" stroke="#8C591E" stroke-width="2"/>' +
        '<rect x="20" y="14" width="24" height="7" rx="2" fill="#D9453A" stroke="#9E2B22" stroke-width="1.5"/>' +
        '<rect x="21" y="29" width="22" height="12" rx="2" fill="#FFF7E6"/>',
    ),
  },
  {
    slug: 'almonds',
    label: 'Nuts / Seeds',
    keywords: ['almond', 'almonds', 'peanut', 'peanuts', 'walnut', 'cashew', 'pecan', 'pistachio', 'chia', 'flax', 'sunflower seed', 'nuts', 'trail mix'],
    dataUrl: svgDataUrl(
      '<path d="M24 22c7 0 11 8 11 15s-4 12-11 12-11-5-11-12 4-15 11-15z" fill="#B87A42" stroke="#7A4C22" stroke-width="2"/>' +
        '<path d="M40 19c7 0 10 8 10 14s-3 11-10 11-10-5-10-11 3-14 10-14z" fill="#CC8E54" stroke="#7A4C22" stroke-width="2"/>',
    ),
  },
  {
    slug: 'olive_oil',
    label: 'Oil / Dressing',
    keywords: ['olive oil', 'avocado oil', 'coconut oil', 'cooking spray', 'oil', 'dressing', 'mayo', 'mayonnaise', 'mustard', 'sauce'],
    dataUrl: svgDataUrl(
      '<path d="M28 12h8v8l7 9v20a4 4 0 0 1-4 4H25a4 4 0 0 1-4-4V29l7-9v-8z" fill="#D9B736" stroke="#9E7E14" stroke-width="2" stroke-linejoin="round"/>' +
        '<rect x="27" y="10" width="10" height="4" rx="1.5" fill="#6E4424"/>',
    ),
  },
  {
    slug: 'honey',
    label: 'Honey / Sweetener',
    keywords: ['honey', 'maple syrup', 'syrup', 'allulose', 'sugar', 'stevia', 'erythritol', 'jam', 'jelly'],
    dataUrl: svgDataUrl(
      '<rect x="18" y="22" width="28" height="28" rx="8" fill="#F2A922" stroke="#B8760B" stroke-width="2"/>' +
        '<rect x="21" y="15" width="22" height="7" rx="2" fill="#8C532B"/>' +
        '<path d="M24 34h16" stroke="#FFE082" stroke-width="3" stroke-linecap="round"/>',
    ),
  },
  {
    slug: 'coffee',
    label: 'Coffee / Tea',
    keywords: ['coffee', 'espresso', 'latte', 'cappuccino', 'americano', 'tea', 'matcha'],
    dataUrl: svgDataUrl(
      '<path d="M16 25h24v16a10 10 0 0 1-10 10h-4a10 10 0 0 1-10-10V25z" fill="#FFFFFF" stroke="#90A4AE" stroke-width="2"/>' +
        '<path d="M40 28h5a5 5 0 0 1 0 10h-5" fill="none" stroke="#90A4AE" stroke-width="2.5"/>' +
        '<ellipse cx="28" cy="25" rx="12" ry="3.5" fill="#6D4428"/>',
    ),
  },
  {
    slug: 'dark_chocolate',
    label: 'Chocolate / Sweet',
    keywords: ['chocolate', 'brownie', 'cookie', 'cake', 'ice cream', 'candy', 'donut', 'doughnut', 'pastry'],
    dataUrl: svgDataUrl(
      '<rect x="16" y="16" width="32" height="32" rx="4" fill="#5D3722" stroke="#3B2012" stroke-width="2"/>' +
        '<path d="M16 27h32M16 37h32M27 16v32M37 16v32" stroke="#3B2012" stroke-width="2"/>',
    ),
  },
  {
    slug: 'burger',
    label: 'Burger / Sandwich',
    keywords: ['burger', 'cheeseburger', 'sandwich', 'chick-fil-a', 'big mac', 'sub', 'panini', 'wrap', 'pizza', 'burrito', 'chipotle'],
    dataUrl: svgDataUrl(
      '<path d="M14 31c0-9 8-14 18-14s18 5 18 14H14z" fill="#E0A150" stroke="#A66B24" stroke-width="2"/>' +
        '<rect x="13" y="31" width="38" height="4" rx="2" fill="#5BA644"/>' +
        '<rect x="13" y="35" width="38" height="6" rx="3" fill="#7A3E26"/>' +
        '<path d="M15 41h34v4a4 4 0 0 1-4 4H19a4 4 0 0 1-4-4v-4z" fill="#E0A150" stroke="#A66B24" stroke-width="2"/>',
    ),
  },
];

const BY_SLUG = new Map(CURATED_GENERIC_ICONS.map((icon) => [icon.slug, icon]));

export function getCuratedGenericIcon(slug: string): CuratedGenericIcon | null {
  return BY_SLUG.get(slug) ?? null;
}

/**
 * Match a food to a curated generic icon by name/category keywords.
 * Returns null if no generic match fits cleanly.
 */
export function matchCuratedGenericIcon(
  name: string,
  brand?: string | null,
  attributes?: FoodAttributes | null,
): CuratedGenericIcon | null {
  const hay = `${name} ${brand ?? ''} ${(attributes?.categories ?? []).join(' ')}`.toLowerCase();
  // Prefer longer multi-word keyword matches first (e.g. "cottage cheese" over "cheese",
  // "sweet potato" over "potato", "peanut butter" over "butter", "protein bar" over "bar").
  let best: { icon: CuratedGenericIcon; len: number } | null = null;
  for (const icon of CURATED_GENERIC_ICONS) {
    for (const kw of icon.keywords) {
      const re = new RegExp(`(^|[^a-z0-9])${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
      if (re.test(hay) && (!best || kw.length > best.len)) {
        best = { icon, len: kw.length };
      }
    }
  }
  return best?.icon ?? null;
}

/** True when a food appears to be a generic/unbranded staple rather than a packaged brand product. */
export function isGenericFood(name: string, brand?: string | null): boolean {
  const b = (brand ?? '').trim().toLowerCase();
  if (!b || b === 'generic' || b === 'usda' || b === 'none') return true;
  if (name.toLowerCase().includes('raw') || name.toLowerCase().includes('fresh')) return true;
  return false;
}
