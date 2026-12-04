<?php
    class EmpruntService
    {
        public function emprunter(int $adherentId, int $livreId): void
        {
            $pdo = new PDO('mysql:host=localhost;dbname=biblio', 'root','secret');
            // 2. Requête SQL au milieu de la logique métier
            $stmt = $pdo->prepare(
                'SELECT COUNT(*) FROM emprunts WHERE adherent_id = ? AND rendu =0'
            );
            $stmt->execute([$adherentId]);
            $nbEmprunts = (int) $stmt->fetchColumn();
            
            // 3. La vraie règle métier, noyée au milieu
            if ($nbEmprunts >= 3) {
                throw new DomainException('Maximum 3 livres');
            }
            // 4. Encore du SQL
            $insert = $pdo->prepare(
                'INSERT INTO emprunts (adherent_id, livre_id, rendu) VALUES (?,?, 0)'
            );
            $insert->execute([$adherentId, $livreId]);
        }
        
        public function hello () {
            echo "hello";
        }
    }