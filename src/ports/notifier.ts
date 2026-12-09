export interface Notificacao {
  titulo: string;
  corpo: string;
  urgente?: boolean;
}

export interface Notifier {
  readonly nome: string;
  notificar(n: Notificacao): Promise<void>;
}
