-- =====================================================================
--  2026-12-23 · Datos de la escuela y contraseñas temporales del personal
--  - Tabla escuela (una sola fila, id = 1): nombre completo, nombre corto, CCT, dirección, turno y logo.
--    Todo lo que muestra el nombre de la escuela (panel, PDF, credenciales, correos, Telegram, manifest)
--    lo toma de aquí. Precarga con los datos del Telebachillerato; la directora los edita en el panel.
--  - admins.debe_cambiar_password: la directora restablece la contraseña de una cuenta con una temporal;
--    al entrar, esa cuenta solo puede cambiarla. sp_cambiar_password_admin la vuelve a poner en 0.
--  - sp_obtener_admin_por_id, sp_obtener_admin_por_email y sp_listar_admins devuelven esa columna.
--  No cambia datos existentes. Se puede correr más de una vez. Igual a lo que trae database/schema.sql.
--  La aplica deploy/actualizar.sh; a mano:
--    mysql -h localhost -P 3306 -u <usuario> -p TBC_AQR < database/migraciones/2026-12-23_escuela_y_cuentas.sql
-- =====================================================================

CREATE TABLE IF NOT EXISTS `escuela` (
  `id` tinyint NOT NULL DEFAULT '1',
  `nombre` varchar(150) NOT NULL,
  `nombre_corto` varchar(40) NOT NULL,
  `cct` varchar(10) DEFAULT NULL,
  `direccion` varchar(255) DEFAULT NULL,
  `turno` enum('matutino','vespertino','nocturno','mixto') DEFAULT NULL,
  `logo_url` varchar(500) DEFAULT NULL,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_escuela_unica` CHECK ((`id` = 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
INSERT IGNORE INTO escuela (id, nombre, nombre_corto, turno)
VALUES (1, 'Telebachillerato Comunitario No. 1 Las Guásimas', 'TBC 1 Las Guásimas', 'vespertino');

-- Columna nueva (solo si falta).
DROP PROCEDURE IF EXISTS `aqr_tmp_columna`;
DELIMITER ;;
CREATE PROCEDURE `aqr_tmp_columna`()
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS
                   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admins' AND COLUMN_NAME = 'debe_cambiar_password') THEN
        ALTER TABLE admins ADD COLUMN `debe_cambiar_password` tinyint(1) NOT NULL DEFAULT '0' AFTER `token_version`;
    END IF;
END ;;
DELIMITER ;
CALL aqr_tmp_columna();
DROP PROCEDURE IF EXISTS `aqr_tmp_columna`;

DROP PROCEDURE IF EXISTS `sp_cambiar_password_admin`;
DELIMITER ;;
CREATE PROCEDURE `sp_cambiar_password_admin`(
    IN p_id INT,
    IN p_password_hash VARCHAR(255)
)
BEGIN
    UPDATE admins
    SET password_hash = p_password_hash, password_cambiado_en = NOW(), token_version = token_version + 1,
        debe_cambiar_password = FALSE
    WHERE id = p_id;
    SELECT ROW_COUNT() AS actualizados;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_listar_admins`;
DELIMITER ;;
CREATE PROCEDURE `sp_listar_admins`()
BEGIN
    SELECT id, nombre, email, rol, activo, creado_en, password_cambiado_en, ultimo_acceso, debe_cambiar_password
    FROM admins
    ORDER BY rol, nombre;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_obtener_admin_por_email`;
DELIMITER ;;
CREATE PROCEDURE `sp_obtener_admin_por_email`(
    IN p_email VARCHAR(150)
)
BEGIN
    SELECT id, nombre, email, password_hash, rol, activo, token_version, debe_cambiar_password
    FROM admins
    WHERE email = p_email
    LIMIT 1;
END ;;
DELIMITER ;

DROP PROCEDURE IF EXISTS `sp_obtener_admin_por_id`;
DELIMITER ;;
CREATE PROCEDURE `sp_obtener_admin_por_id`(
    IN p_id INT
)
BEGIN
    SELECT id, nombre, email, password_hash, rol, activo, token_version, debe_cambiar_password,
           UNIX_TIMESTAMP(password_cambiado_en) AS password_cambiado_ts
    FROM admins
    WHERE id = p_id;
END ;;
DELIMITER ;
