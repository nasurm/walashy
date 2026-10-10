-- 003_locale: Arabic and English. Users choose a language; notifications are written in the
-- recipient's language (the sender cannot read the recipient's profile, so the choice happens
-- inside this SECURITY DEFINER function).

ALTER TABLE users ADD COLUMN locale text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'ar'));

CREATE FUNCTION app_notify_i18n(p_user uuid, p_type text, p_title_en text, p_body_en text,
                                p_title_ar text, p_body_ar text, p_link text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO notifications (user_id, type, title, body, link)
  SELECT p_user, p_type,
         CASE WHEN u.locale = 'ar' THEN p_title_ar ELSE p_title_en END,
         CASE WHEN u.locale = 'ar' THEN p_body_ar ELSE p_body_en END,
         p_link
  FROM users u WHERE u.id = p_user;
$$;

GRANT EXECUTE ON FUNCTION app_notify_i18n(uuid, text, text, text, text, text, text) TO :app_role;
