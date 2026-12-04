-- Postgres -> BullMQ -> Elasticsearch change notifications.
-- Triggers emit compact pg_notify payloads; the backend listener turns each
-- notification into a BullMQ job that re-reads the current row from Postgres.

CREATE OR REPLACE FUNCTION cartura_notify_search_change(
  p_entity text,
  p_id uuid,
  p_operation text
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(
    'cartura_search_changes',
    json_build_object(
      'entity', p_entity,
      'id', p_id::text,
      'operation', p_operation
    )::text
  );
END;
$$;

CREATE OR REPLACE FUNCTION cartura_search_entity_trigger()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_entity text := TG_ARGV[0];
  v_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_id := OLD.id;
  ELSE
    v_id := NEW.id;
  END IF;

  PERFORM cartura_notify_search_change(v_entity, v_id, TG_OP);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION cartura_search_product_categories_trigger()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_product_id uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM cartura_notify_search_change('product', OLD.product_id, 'UPDATE');
  END IF;

  IF TG_OP <> 'DELETE' THEN
    PERFORM cartura_notify_search_change('product', NEW.product_id, 'UPDATE');
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION cartura_search_categories_trigger()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_category_ids uuid[];
  v_category_id uuid;
  v_product_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_category_ids := ARRAY[OLD.id];
  ELSIF TG_OP = 'INSERT' THEN
    v_category_ids := ARRAY[NEW.id];
  ELSE
    v_category_ids := ARRAY[OLD.id, NEW.id];
  END IF;

  FOREACH v_category_id IN ARRAY v_category_ids LOOP
    PERFORM cartura_notify_search_change('category', v_category_id, TG_OP);
  END LOOP;

  FOR v_product_id IN
    SELECT DISTINCT pc.product_id
    FROM product_categories pc
    WHERE pc.category_id = ANY(v_category_ids)
  LOOP
    PERFORM cartura_notify_search_change('product', v_product_id, 'UPDATE');
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION cartura_search_users_trigger()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_user_ids uuid[];
  v_user_id uuid;
  v_order_id uuid;
  v_payment_id uuid;
  v_refund_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_user_ids := ARRAY[OLD.id];
  ELSIF TG_OP = 'INSERT' THEN
    v_user_ids := ARRAY[NEW.id];
  ELSE
    v_user_ids := ARRAY[OLD.id, NEW.id];
  END IF;

  FOREACH v_user_id IN ARRAY v_user_ids LOOP
    PERFORM cartura_notify_search_change('user', v_user_id, TG_OP);
  END LOOP;

  FOR v_order_id IN
    SELECT DISTINCT o.id FROM orders o WHERE o.user_id = ANY(v_user_ids)
  LOOP
    PERFORM cartura_notify_search_change('order', v_order_id, 'UPDATE');
  END LOOP;

  FOR v_payment_id IN
    SELECT DISTINCT p.id
    FROM payments p
    INNER JOIN orders o ON o.id = p.order_id
    WHERE o.user_id = ANY(v_user_ids)
  LOOP
    PERFORM cartura_notify_search_change('payment', v_payment_id, 'UPDATE');
  END LOOP;

  FOR v_refund_id IN
    SELECT DISTINCT r.id
    FROM refunds r
    LEFT JOIN payments p ON p.id = r.payment_id
    LEFT JOIN orders o ON o.id = p.order_id
    WHERE r.initiated_by = ANY(v_user_ids)
       OR r.reviewed_by = ANY(v_user_ids)
       OR o.user_id = ANY(v_user_ids)
  LOOP
    PERFORM cartura_notify_search_change('refund', v_refund_id, 'UPDATE');
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION cartura_search_orders_trigger()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_order_ids uuid[];
  v_order_id uuid;
  v_payment_id uuid;
  v_refund_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_order_ids := ARRAY[OLD.id];
  ELSIF TG_OP = 'INSERT' THEN
    v_order_ids := ARRAY[NEW.id];
  ELSE
    v_order_ids := ARRAY[OLD.id, NEW.id];
  END IF;

  FOREACH v_order_id IN ARRAY v_order_ids LOOP
    PERFORM cartura_notify_search_change('order', v_order_id, TG_OP);
  END LOOP;

  FOR v_payment_id IN
    SELECT DISTINCT p.id FROM payments p WHERE p.order_id = ANY(v_order_ids)
  LOOP
    PERFORM cartura_notify_search_change('payment', v_payment_id, 'UPDATE');
  END LOOP;

  FOR v_refund_id IN
    SELECT DISTINCT r.id
    FROM refunds r
    INNER JOIN payments p ON p.id = r.payment_id
    WHERE p.order_id = ANY(v_order_ids)
  LOOP
    PERFORM cartura_notify_search_change('refund', v_refund_id, 'UPDATE');
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION cartura_search_payments_trigger()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_payment_ids uuid[];
  v_payment_id uuid;
  v_refund_id uuid;
  v_event_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_payment_ids := ARRAY[OLD.id];
  ELSIF TG_OP = 'INSERT' THEN
    v_payment_ids := ARRAY[NEW.id];
  ELSE
    v_payment_ids := ARRAY[OLD.id, NEW.id];
  END IF;

  FOREACH v_payment_id IN ARRAY v_payment_ids LOOP
    PERFORM cartura_notify_search_change('payment', v_payment_id, TG_OP);
  END LOOP;

  FOR v_refund_id IN
    SELECT DISTINCT r.id FROM refunds r WHERE r.payment_id = ANY(v_payment_ids)
  LOOP
    PERFORM cartura_notify_search_change('refund', v_refund_id, 'UPDATE');
  END LOOP;

  FOR v_event_id IN
    SELECT DISTINCT e.id
    FROM payment_webhook_events e
    WHERE e.payment_id = ANY(v_payment_ids)
  LOOP
    PERFORM cartura_notify_search_change('paymentWebhookEvent', v_event_id, 'UPDATE');
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION cartura_search_role_permissions_trigger()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_role_ids uuid[];
  v_role_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_role_ids := ARRAY[OLD.role_id];
  ELSIF TG_OP = 'INSERT' THEN
    v_role_ids := ARRAY[NEW.role_id];
  ELSE
    v_role_ids := ARRAY[OLD.role_id, NEW.role_id];
  END IF;

  FOREACH v_role_id IN ARRAY v_role_ids LOOP
    PERFORM cartura_notify_search_change('role', v_role_id, 'UPDATE');
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION cartura_search_permissions_trigger()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_permission_ids uuid[];
  v_permission_id uuid;
  v_role_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_permission_ids := ARRAY[OLD.id];
  ELSIF TG_OP = 'INSERT' THEN
    v_permission_ids := ARRAY[NEW.id];
  ELSE
    v_permission_ids := ARRAY[OLD.id, NEW.id];
  END IF;

  FOR v_role_id IN
    SELECT DISTINCT rp.role_id
    FROM role_permissions rp
    WHERE rp.permission_id = ANY(v_permission_ids)
  LOOP
    PERFORM cartura_notify_search_change('role', v_role_id, 'UPDATE');
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION cartura_search_order_related_trigger()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_order_ids uuid[];
  v_order_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_order_ids := ARRAY[OLD.order_id];
  ELSIF TG_OP = 'INSERT' THEN
    v_order_ids := ARRAY[NEW.order_id];
  ELSE
    v_order_ids := ARRAY[OLD.order_id, NEW.order_id];
  END IF;

  FOREACH v_order_id IN ARRAY v_order_ids LOOP
    PERFORM cartura_notify_search_change('order', v_order_id, 'UPDATE');
  END LOOP;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS cartura_search_sync ON products;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON products
  FOR EACH ROW EXECUTE FUNCTION cartura_search_entity_trigger('product');

DROP TRIGGER IF EXISTS cartura_search_sync ON categories;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON categories
  FOR EACH ROW EXECUTE FUNCTION cartura_search_categories_trigger();

DROP TRIGGER IF EXISTS cartura_search_sync ON product_categories;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON product_categories
  FOR EACH ROW EXECUTE FUNCTION cartura_search_product_categories_trigger();

DROP TRIGGER IF EXISTS cartura_search_sync ON users;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION cartura_search_users_trigger();

DROP TRIGGER IF EXISTS cartura_search_sync ON roles;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON roles
  FOR EACH ROW EXECUTE FUNCTION cartura_search_entity_trigger('role');

DROP TRIGGER IF EXISTS cartura_search_sync ON role_permissions;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON role_permissions
  FOR EACH ROW EXECUTE FUNCTION cartura_search_role_permissions_trigger();

DROP TRIGGER IF EXISTS cartura_search_sync ON permissions;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON permissions
  FOR EACH ROW EXECUTE FUNCTION cartura_search_permissions_trigger();

DROP TRIGGER IF EXISTS cartura_search_sync ON orders;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON orders
  FOR EACH ROW EXECUTE FUNCTION cartura_search_orders_trigger();

DROP TRIGGER IF EXISTS cartura_search_sync ON order_items;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON order_items
  FOR EACH ROW EXECUTE FUNCTION cartura_search_order_related_trigger();

DROP TRIGGER IF EXISTS cartura_search_sync ON order_addresses;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON order_addresses
  FOR EACH ROW EXECUTE FUNCTION cartura_search_order_related_trigger();

DROP TRIGGER IF EXISTS cartura_search_sync ON payments;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION cartura_search_payments_trigger();

DROP TRIGGER IF EXISTS cartura_search_sync ON payment_webhook_events;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON payment_webhook_events
  FOR EACH ROW EXECUTE FUNCTION cartura_search_entity_trigger('paymentWebhookEvent');

DROP TRIGGER IF EXISTS cartura_search_sync ON refunds;
CREATE TRIGGER cartura_search_sync
  AFTER INSERT OR UPDATE OR DELETE ON refunds
  FOR EACH ROW EXECUTE FUNCTION cartura_search_entity_trigger('refund');
