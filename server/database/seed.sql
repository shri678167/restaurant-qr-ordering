INSERT INTO restaurants (slug, name, phone, address, currency_code)
VALUES ('saffron-and-sage', 'Saffron & Sage', '', '', 'INR')
ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO menu_categories (restaurant_id, name, display_order)
SELECT r.id, category.name, category.display_order
FROM restaurants r
CROSS JOIN (VALUES
  ('Starters', 1),
  ('Mains', 2),
  ('Biryani', 3),
  ('Drinks', 4),
  ('Desserts', 5)
) AS category(name, display_order)
WHERE r.slug = 'saffron-and-sage'
ON CONFLICT (restaurant_id, name)
DO UPDATE SET display_order = EXCLUDED.display_order;

INSERT INTO restaurant_tables (restaurant_id, table_number)
SELECT r.id, table_data.table_number::TEXT
FROM restaurants r
CROSS JOIN generate_series(1, 12) AS table_data(table_number)
WHERE r.slug = 'saffron-and-sage'
ON CONFLICT (restaurant_id, table_number) DO NOTHING;

INSERT INTO menu_items (
  restaurant_id,
  category_id,
  name,
  description,
  price,
  is_vegetarian,
  image_url,
  rating,
  badge,
  display_order
)
SELECT
  r.id,
  category.id,
  item.name,
  item.description,
  item.price,
  item.is_vegetarian,
  item.image_url,
  item.rating,
  item.badge,
  item.display_order
FROM restaurants r
CROSS JOIN (VALUES
  ('Panner platter', 'Starters', 'A generous platter of grilled paneer with peppers and chutney.', 210, TRUE,
   'https://images.unsplash.com/photo-1567188040759-fb8a883dc6d8?auto=format&fit=crop&w=900&q=85', 4.9, 'Guest favourite', 1),
  ('Butter chicken', 'Mains', 'Slow-cooked chicken in our creamy tomato makhani.', 420, FALSE,
   'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?auto=format&fit=crop&w=900&q=85', 4.8, 'Bestseller', 2),
  ('Hyderabadi dum biryani', 'Biryani', 'Fragrant basmati, tender chicken & golden saffron.', 210, FALSE,
   'https://images.unsplash.com/photo-1633945274405-b6c8069047b0?auto=format&fit=crop&w=900&q=85', 4.9, 'House special', 3),
  ('Garden crunch salad', 'Starters', 'Fresh greens, cucumber, pomegranate & citrus dressing.', 180, TRUE,
   'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=900&q=85', 4.7, NULL, 4),
  ('Smoky dal makhani', 'Mains', 'Black lentils simmered overnight with a touch of cream.', 210, TRUE,
   'https://images.unsplash.com/photo-1546833999-b9f581a1996d?auto=format&fit=crop&w=900&q=85', 4.8, NULL, 5),
  ('Chocolate Overload Milkshake', 'Drinks', 'A rich chocolate milkshake finished with extra chocolate.', 70, TRUE,
   'https://images.unsplash.com/photo-1553787499-6f9133860278?auto=format&fit=crop&w=900&q=85', 4.8, 'Seasonal', 6),
  ('Strawberry Cream Pudding', 'Desserts', 'Creamy chilled pudding layered with sweet strawberry.', 70, TRUE,
   'https://images.unsplash.com/photo-1488477181946-6428a0291777?auto=format&fit=crop&w=900&q=85', 4.9, NULL, 7),
  ('Spiced Herbal Tea', 'Drinks', 'A soothing herbal tea infused with warming spices.', 30, TRUE,
   'https://images.unsplash.com/photo-1571934811356-5cc061b6821f?auto=format&fit=crop&w=900&q=85', 4.7, NULL, 8)
) AS item(name, category_name, description, price, is_vegetarian, image_url, rating, badge, display_order)
JOIN menu_categories category
  ON category.restaurant_id = r.id
  AND category.name = item.category_name
WHERE r.slug = 'saffron-and-sage'
ON CONFLICT (restaurant_id, name) DO UPDATE SET
  category_id = EXCLUDED.category_id,
  description = EXCLUDED.description,
  price = EXCLUDED.price,
  is_vegetarian = EXCLUDED.is_vegetarian,
  image_url = EXCLUDED.image_url,
  rating = EXCLUDED.rating,
  badge = EXCLUDED.badge,
  display_order = EXCLUDED.display_order,
  updated_at = NOW();
