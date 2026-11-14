-- =====================================================================
--  2026-10-26 · Recuperación de contraseña de la directora por Telegram
--  - admins: chat de Telegram de la cuenta (para recibir los códigos).
--  - admin_codigos: código de vinculación (15 min) y de recuperación (10 min).
--    Solo se guarda el HMAC-SHA256 del código, nunca el código.
--    Uno vigente por cuenta y tipo: pedir otro reemplaza al anterior.
--  Ejecutar una sola vez:
--    mysql -h localhost -P 3306 -u <usuario> -p TBC_AQR < database/migraciones/2026-10-26_recuperacion_telegram.sql
-- =====================================================================

ALTER TABLE `admins`
  ADD COLUMN `telegram_chat_id` varchar(50) DEFAULT NULL AFTER `password_cambiado_en`,
  ADD COLUMN `telegram_vinculado_en` datetime DEFAULT NULL AFTER `telegram_chat_id`,
  ADD UNIQUE KEY `uq_admins_telegram_chat_id` (`telegram_chat_id`);

CREATE TABLE `admin_codigos` (
  `id_admin` int NOT NULL,
  `tipo` enum('vincular_telegram','recuperar_password') NOT NULL,
  `codigo_hash` char(64) NOT NULL,
  `intentos` tinyint NOT NULL DEFAULT '0',
  `expira_en` datetime NOT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_admin`,`tipo`),
  KEY `idx_admin_codigos_hash` (`codigo_hash`),
  CONSTRAINT `fk_admin_codigos_admin` FOREIGN KEY (`id_admin`) REFERENCES `admins` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
