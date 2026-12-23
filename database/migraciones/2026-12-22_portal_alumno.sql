-- =====================================================================
--  2026-12-22 · Portal del alumno
--  - Tabla alumno_cuentas: la cuenta del alumno para ver su credencial, calificaciones y asistencia.
--    Separada de admins. Una por alumno; se crea cuando la directora genera el primer código de acceso
--    y nunca se borra (así el número de alumno no se reutiliza).
--    numero: usuario de 6 dígitos al azar. password_hash: bcrypt (NULL hasta activar o tras un código
--    nuevo). codigo_hash: HMAC-SHA256 del código de activación (un solo uso, vence en codigo_vence).
--    intentos: fallos seguidos (código o contraseña). bloqueada_hasta: bloqueo temporal por fallos.
--    activo: la directora puede desactivar el acceso; dar de baja al alumno también lo desactiva.
--  - sp_registrar_asistencia recibe p_confirmar_salida: una salida antes de la hora de salida solo se
--    registra si el escáner la confirmó; si no, responde 'SALIDA_ANTICIPADA_SIN_CONFIRMAR'.
--  No cambia ningún dato existente. Se puede correr más de una vez. Igual a lo que trae
--  database/schema.sql. La aplica deploy/actualizar.sh; a mano:
--    mysql -h localhost -P 3306 -u <usuario> -p TBC_AQR < database/migraciones/2026-12-22_portal_alumno.sql
-- =====================================================================

CREATE TABLE IF NOT EXISTS `alumno_cuentas` (
  `id_alumno` int NOT NULL,
  `numero` char(6) NOT NULL,
  `password_hash` varchar(255) DEFAULT NULL,
  `token_version` int NOT NULL DEFAULT '0',
  `codigo_hash` char(64) DEFAULT NULL,
  `codigo_vence` datetime DEFAULT NULL,
  `intentos` tinyint NOT NULL DEFAULT '0',
  `bloqueada_hasta` datetime DEFAULT NULL,
  `activo` tinyint(1) NOT NULL DEFAULT '1',
  `ultimo_acceso` datetime DEFAULT NULL,
  `activada_en` datetime DEFAULT NULL,
  `creado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `actualizado_en` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id_alumno`),
  UNIQUE KEY `uq_alumno_cuentas_numero` (`numero`),
  CONSTRAINT `fk_alumno_cuentas_alumno` FOREIGN KEY (`id_alumno`) REFERENCES `alumnos` (`id`),
  CONSTRAINT `chk_alumno_cuentas_numero` CHECK (regexp_like(`numero`, _utf8mb4'^[1-9][0-9]{5}$'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

DROP PROCEDURE IF EXISTS `sp_registrar_asistencia`;
DELIMITER ;;
CREATE PROCEDURE `sp_registrar_asistencia`(
    IN p_qr_token VARCHAR(100),
    IN p_registrado_por INT,
    IN p_confirmar_salida BOOLEAN
)
BEGIN
    DECLARE v_minutos_minimos INT DEFAULT 10;
    DECLARE v_id_alumno INT;
    DECLARE v_activo BOOLEAN;
    DECLARE v_entrada DATETIME;
    DECLARE v_salida DATETIME;
    DECLARE v_nuevo_tipo ENUM('entrada','salida');
    DECLARE v_estado ENUM('puntual','retardo','anticipada');
    DECLARE v_ahora DATETIME DEFAULT NOW();
    DECLARE v_motivo VARCHAR(150);
    DECLARE v_hora_entrada TIME;
    DECLARE v_hora_salida TIME;
    DECLARE v_hora_programada TIME;
    DECLARE v_tolerancia INT;
    DECLARE v_id_asistencia INT;
    DECLARE v_mensaje VARCHAR(200);

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    START TRANSACTION;

    SELECT id, activo INTO v_id_alumno, v_activo
    FROM alumnos
    WHERE qr_token = p_qr_token
    LIMIT 1
    FOR UPDATE;

    IF v_id_alumno IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QR no reconocido';
    END IF;

    IF v_activo = FALSE THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Alumno inactivo';
    END IF;

    SET v_motivo = fn_motivo_sin_clases(DATE(v_ahora));
    IF v_motivo IS NOT NULL THEN
        SET v_mensaje = CONCAT('Hoy no hay clases (', v_motivo, ')');
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_mensaje;
    END IF;

    SET v_hora_entrada = fn_hora_entrada(DATE(v_ahora));
    SET v_hora_salida = fn_hora_salida(DATE(v_ahora));
    SELECT tolerancia_minutos INTO v_tolerancia FROM configuracion WHERE id = 1;

    SELECT MAX(IF(tipo = 'entrada', fecha_hora, NULL)), MAX(IF(tipo = 'salida', fecha_hora, NULL))
    INTO v_entrada, v_salida
    FROM asistencias
    WHERE id_alumno = v_id_alumno
      AND fecha_hora >= CURDATE() AND fecha_hora < CURDATE() + INTERVAL 1 DAY;

    IF v_entrada IS NULL THEN
        SET v_nuevo_tipo = 'entrada';
        SET v_hora_programada = v_hora_entrada;
        SET v_estado = IF(v_ahora > TIMESTAMP(DATE(v_ahora), v_hora_entrada) + INTERVAL v_tolerancia MINUTE, 'retardo', 'puntual');
    ELSEIF v_salida IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El alumno ya registró su entrada y su salida hoy';
    ELSEIF TIMESTAMPDIFF(MINUTE, v_entrada, v_ahora) < v_minutos_minimos THEN
        SET v_mensaje = CONCAT('Entrada ya registrada a las ', DATE_FORMAT(v_entrada, '%H:%i'),
                               '. La salida se permite después de ', v_minutos_minimos, ' minutos');
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_mensaje;
    ELSE
        SET v_nuevo_tipo = 'salida';
        SET v_hora_programada = v_hora_salida;
        SET v_estado = IF(v_ahora < TIMESTAMP(DATE(v_ahora), v_hora_salida), 'anticipada', 'puntual');
        -- Salida antes de la hora: solo si el escáner la confirmó (nunca una salida sin querer).
        IF v_estado = 'anticipada' AND NOT COALESCE(p_confirmar_salida, FALSE) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SALIDA_ANTICIPADA_SIN_CONFIRMAR';
        END IF;
    END IF;

    INSERT INTO asistencias (id_alumno, tipo, estado, hora_programada, fecha_hora, registrado_por)
    VALUES (v_id_alumno, v_nuevo_tipo, v_estado, v_hora_programada, v_ahora, p_registrado_por);
    SET v_id_asistencia = LAST_INSERT_ID();

    COMMIT;

    SELECT v_id_asistencia AS id_asistencia,
           a.id, a.nombre, a.grado, a.foto_url,
           v_nuevo_tipo AS tipo_registrado, v_estado AS estado,
           TIME_FORMAT(v_hora_programada, '%H:%i') AS hora_programada,
           v_ahora AS fecha_hora
    FROM alumnos a
    WHERE a.id = v_id_alumno;

    SELECT p.id, p.nombre, p.telegram_chat_id
    FROM alumno_tutores t
    JOIN padres p ON p.id = t.id_padre
    WHERE t.id_alumno = v_id_alumno
      AND p.telegram_vinculado = TRUE
      AND p.notificaciones_activas = TRUE
      AND p.telegram_chat_id IS NOT NULL;
END ;;
DELIMITER ;
